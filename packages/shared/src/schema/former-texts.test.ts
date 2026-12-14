import { describe, expect, it, vi } from 'vitest';

import { changedAssessmentSections } from '../domain/assessment-diff';
import { parseSurveyRow } from '../domain/survey-import';
import {
  EXERCISES,
  formerTextPairs,
  MASTER_VERSION,
  OBSERVATION_FORMER_TEXTS,
  SURVEY_TROUBLE_COLUMNS,
  TROUBLE_FORMER_TEXTS,
  troubleProfileOf,
  type ExerciseKey,
  type WordedChoice,
} from '../master';
import { RuleBasedReportGenerator } from '../report';
import {
  assessmentDataCompletedSchema,
  assessmentPatchRequestSchema,
  parseStoredAssessmentData,
  reportedInputSchema,
} from './assessment';

/**
 * 選択肢（お困りごと・見えた動作）の文言を変えたあとも、変える前の文言で保存した入力が通しで扱えることを確かめる。
 *
 * マスタに実際の過去の文言（formerTexts）が入ったら、下の「すべての過去の文言」のテストがその組を自動で確かめる。
 * まだ実際の過去の文言が無くても仕組みを確かめられるよう、SIMULATED のとおりに文言を変えたことにして
 * （buildFormerTextMap に渡る選択肢へ formerTexts を足して）同じテストを通す。
 * 文言を変えるときの手順は AGENTS.md §6「選択肢の文言を変えるとき」。
 */
const SIMULATED = vi.hoisted(() => ({
  // 言い回しを変えた（1対1）
  posture: { former: '（変更前）姿勢がすぐ崩れる', current: '姿勢がすぐ崩れる／机に伏せる・寝転がる' },
  // 2つの項目を1つにまとめた
  ballThrow: { former: '（変更前）ボールを投げるのが苦手', current: 'ボールを投げる・受けるのが苦手' },
  ballCatch: { former: '（変更前）ボールを受けるのが苦手', current: 'ボールを投げる・受けるのが苦手' },
  // 見えた動作の言い回しを変えた（当日の様子の注記に使う項目と、ふつうの項目）
  condition: { label: '見えた動作（ラインウォーク）', former: '（変更前）指示が通りにくい', current: '指示理解の難しさ' },
  throwing: { label: '見えた動作（お手玉キャッチ）', former: '（変更前）投げる方向がばらつく', current: '投げる高さや方向がばらつく' },
}));

vi.mock('../master/former-texts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../master/former-texts')>();
  const { posture, ballThrow, ballCatch, condition, throwing } = SIMULATED;
  const simulated: Record<string, { former: string; current: string }[]> = {
    'お困りごと': [posture, ballThrow, ballCatch],
    [condition.label]: [condition],
    [throwing.label]: [throwing],
  };
  return {
    ...actual,
    buildFormerTextMap: (choices: readonly WordedChoice[], label: string) => actual.buildFormerTextMap(
      choices.map((choice) => ({
        ...choice,
        formerTexts: [
          ...actual.formerTextsOf(choice),
          ...(simulated[label] ?? []).filter((pair) => pair.current === choice.text).map((pair) => pair.former),
        ],
      })),
      label,
    ),
  };
});

const troublePairs = formerTextPairs(TROUBLE_FORMER_TEXTS);
const observationPairs = EXERCISES.flatMap((exercise) => formerTextPairs(OBSERVATION_FORMER_TEXTS[exercise.key])
  .map((pair) => ({ key: exercise.key as ExerciseKey, ...pair })));

/** 保存済みの入力（完了した回）。troubles と observations だけ差し替える。 */
function storedData(troubles: string[], observations: Partial<Record<ExerciseKey, string[]>> = {}) {
  return {
    lv: { post: 5, eyeh: 5, hand: 5 },
    observations,
    observationNotes: {},
    engagement: {},
    troubles,
    copm: [],
  };
}

async function reportFor(data: ReturnType<typeof storedData>) {
  return new RuleBasedReportGenerator().generate({
    child: { name: 'はると', honorific: 'kun', grade: '小学1年生', gradeCode: 'e1', ageHint: '6〜7歳', ageGroup: 'sch', joinedMonth: '2026-03' },
    coach: { displayName: 'さとうコーチ' },
    assessment: { seqNo: 1, assessedOn: '2026-09-01', unlockExt: false, data: assessmentDataCompletedSchema.parse(data) },
    master: { version: MASTER_VERSION },
    generatedAt: '2026-09-01T00:00:00.000Z',
  });
}

/** 事前アンケートの9つのセル。お困りごとの文言を、その項目のカテゴリの列に入れる。 */
function surveyRowWith(troubleText: string, categoryOfCurrent: string) {
  return SURVEY_TROUBLE_COLUMNS.map((column) => (column.category === categoryOfCurrent ? troubleText : ''))
    .concat(['', '', '', ''])
    .join('\t');
}

describe('選択肢の文言を変えたあとの、変える前の文言で保存した入力', () => {
  it('再現のための過去の文言がマスタに入っている（このテストが空回りしていない）', () => {
    expect(troublePairs).toEqual(expect.arrayContaining([SIMULATED.posture, SIMULATED.ballThrow, SIMULATED.ballCatch]));
    expect(observationPairs).toEqual(expect.arrayContaining([
      { key: 'post', former: SIMULATED.condition.former, current: SIMULATED.condition.current },
      { key: 'eyeh', former: SIMULATED.throwing.former, current: SIMULATED.throwing.current },
    ]));
  });

  describe('すべての過去の文言（お困りごと）', () => {
    it.each(troublePairs)('「$former」', async ({ former, current }) => {
      // 保存済みの入力（assessments.data）・レポートを作ったときの入力（reports.assessment_input）を読める。
      expect(parseStoredAssessmentData(storedData([former])).troubles).toEqual([current]);
      expect(reportedInputSchema.parse({ assessedOn: '2026-09-01', unlockExt: false, data: storedData([former]) }).data.troubles).toEqual([current]);
      // 古い画面・端末に残った下書きからの保存も止めず、今の文言で保存する。
      expect(assessmentPatchRequestSchema.parse({ data: { troubles: [former] }, updatedAt: '2026-09-01T00:00:00.000Z' }).data.troubles).toEqual([current]);
      // 作成時の文言のまま保存したレポートの本文からも、カテゴリ（アイコン）・ドメインを引ける。
      expect(troubleProfileOf(former)).toEqual(troubleProfileOf(current));
      // レポートの判定は、今の文言で入れた場合と同じになる。
      expect(await reportFor(storedData([former]))).toEqual(await reportFor(storedData([current])));
      // レポートを作ったときの入力が変える前の文言でも、今の入力と比べて「未反映の変更」にならない。
      const reported = parseStoredAssessmentData(storedData([former]));
      const now = parseStoredAssessmentData(storedData([current]));
      expect(changedAssessmentSections(
        { assessedOn: '2026-09-01', unlockExt: false, data: reported },
        { assessedOn: '2026-09-01', unlockExt: false, data: now },
      )).toEqual([]);
      // 事前アンケートの、フォームの選択肢を変える前の回答も今の文言で取り込む。
      const category = troubleProfileOf(current)!.category.id;
      const survey = parseSurveyRow(surveyRowWith(former, category));
      expect(survey.ok && survey.answers.troubles).toEqual([current]);
      expect(survey.ok && survey.skipped.troubles).toEqual([]);
    });
  });

  describe('すべての過去の文言（見えた動作）', () => {
    it.each(observationPairs)('$key「$former」', async ({ key, former, current }) => {
      expect(parseStoredAssessmentData(storedData([], { [key]: [former] })).observations[key]).toEqual([current]);
      expect(assessmentPatchRequestSchema.parse({ data: { observations: { [key]: [former] } }, updatedAt: '2026-09-01T00:00:00.000Z' }).data.observations?.[key]).toEqual([current]);
      // 当日の様子の注記（conditionNotes）も含め、レポートは今の文言で入れた場合と同じになる。
      const lv = { post: 5, eyeh: 5, hand: 5, sacc: 5, inhi: 5 };
      const unlockExt = !EXERCISES.find((exercise) => exercise.key === key)!.core;
      const generate = (text: string) => new RuleBasedReportGenerator().generate({
        child: { name: 'はると', honorific: 'kun', grade: '小学1年生', gradeCode: 'e1', ageHint: '6〜7歳', ageGroup: 'sch', joinedMonth: '2026-03' },
        coach: { displayName: 'さとうコーチ' },
        assessment: { seqNo: 1, assessedOn: '2026-09-01', unlockExt, data: assessmentDataCompletedSchema.parse({ ...storedData([], { [key]: [text] }), lv }) },
        master: { version: MASTER_VERSION },
        generatedAt: '2026-09-01T00:00:00.000Z',
      });
      expect(await generate(former)).toEqual(await generate(current));
    });
  });

  it('2つの項目を1つにまとめた場合、両方を選んでいた回は1つの項目として読む', () => {
    const { ballThrow, ballCatch } = SIMULATED;
    expect(parseStoredAssessmentData(storedData([ballThrow.former, 'よく物にぶつかる・つまずく', ballCatch.former])).troubles)
      .toEqual([ballThrow.current, 'よく物にぶつかる・つまずく']);
  });

  it('当日の様子の項目を変える前の文言で選んでいた回も、当日の様子の注記を出す', async () => {
    const { condition } = SIMULATED;
    const report = await reportFor(storedData([], { post: [condition.former] }));
    expect(report.conditionNotes).toEqual([{ key: 'post', name: 'ラインウォーク', notes: [condition.current] }]);
  });

  it('過去の文言にも今の文言にも当たらない文言は、これまでどおり読まない（消した項目は移行方針が要る）', () => {
    expect(() => parseStoredAssessmentData(storedData(['マスタにない困りごと']))).toThrow();
  });
});
