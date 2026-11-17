import { describe, expect, it } from 'vitest';

import { COPM_RECORD_MAX, WANT_GROUPS, WANT_ITEMS, wantToGoalText } from '../master/goals';
import { SURVEY_COLUMN_COUNT, SURVEY_TROUBLE_COLUMNS, SURVEY_WANT_COLUMNS } from '../master/survey-form';
import { TROUBLE_CATEGORIES, TROUBLE_ITEMS } from '../master/troubles';
import { emptyCopmGoal, parseStoredAssessmentData } from '../schema/assessment';
import {
  applySurveyAnswers,
  parseSurveyRow,
  surveyReplacedFields,
  type SurveyAnswers,
} from './survey-import';

const POSTURE = '姿勢がすぐ崩れる／机に伏せる・寝転がる';
const BALL = 'ボールを投げる・受けるのが苦手';
const COLUMN_LABELS = [...SURVEY_TROUBLE_COLUMNS, ...SURVEY_WANT_COLUMNS].map((column) => column.label);
type ColumnLabel = (typeof COLUMN_LABELS)[number];

/** 回答シートの9つのセル（設問名 → 値）を、スプレッドシートからコピーしたときのタブ区切りにする。 */
function sheetCells(values: Partial<Record<ColumnLabel, string>>): string {
  return COLUMN_LABELS.map((label) => values[label] ?? '').join('\t');
}

const answeredCells: Partial<Record<ColumnLabel, string>> = {
  '③姿勢・身体の使い方': POSTURE,
  '④運動・手先の不器用さ': BALL,
  '①運動面': '球技が上手になる, 公園の遊具で遊べるようになる',
};

/**
 * フォームのすべての選択肢にチェックを入れて回答したときの9つのセル（2026-11-17 に受け取った実物）。
 * フォームの選択肢とマスタの文言（できるようになりたいことは仮の文言）がずれたら、ここで分かる。
 */
const ALL_CHECKED: Record<ColumnLabel, string> = {
  '①学習・見る・手を使う': '行を読み飛ばす／読むところを見失う（絵本・教科書）, 黒板やお手本を写すのが遅い・間に合わない, ぬり絵や書字が枠から大きくはみ出す, 見本を見ながら積み木やブロックを同じに作れない, ふたつの指示を同時に持っていられない, 本や画面を見ているとすぐ疲れる',
  '②落ち着き・切り替え': '順番を待てない／思いついたまま先に動く, いちど始めると切り替えられない, 落ち着いて座っていられない, 負けたり失敗したりすると強く崩れる, 環境が変わると強く不安になる, ざわざわした場所が苦手',
  '③姿勢・身体の使い方': '姿勢がすぐ崩れる／机に伏せる・寝転がる, 力加減が極端（強すぎる・弱すぎる）, 座っているときに頭や体がよく傾く, すぐ「疲れた」と言う／疲れやすい, 自分の体の大きさの感覚がつかめていない, 片足立ちやジャンプがふらつく',
  '④運動・手先の不器用さ': 'ボールを投げる・受けるのが苦手, 字を書くと線がガタガタ／筆圧が不安定, リズム運動（縄跳び・手拍子）が合わない, 体育や遊びで、自分がどこに立てばいいか分からない, 遊具に自分から近づかない／こわがる, 走ると腕と脚の動きがちぐはぐ',
  '⑤日常生活・生活習慣': '朝の支度や着替えに時間がかかる, ボタンやひも結びが苦手, 忘れ物・なくし物が多い, よく物にぶつかる・つまずく, 食事のときに姿勢が崩れる／よくこぼす, 次に何をするかの段取りが苦手',
  '①運動面': '縄跳びが跳べるようになる, 鉄棒ができるようになる, 跳び箱が跳べるようになる, マット運動（前転・後転・側転）ができるようになる, 自転車に乗れるようになる, 泳げるようになる, かけっこが速くなる, スキップ・ケンケンができるようになる, 球技が上手になる, 公園の遊具で遊べるようになる, 動きの模倣（ダンスなども含む）ができるようになる',
  '②学習面': '字をきれいに書けるようになる, 板書を写すのが間に合うようになる, 音読で行を飛ばさず読めるようになる',
  '③生活': 'お箸が上手に使えるようになる, 姿勢よく座れるようになる, 着替え・ボタンが自分でできるようになる, 食事でこぼさず食べられるようになる, 朝の支度を自分で進められるようになる',
  '④気持ち・対人': '順番を待つ・気持ちを切り替えられるようになる, 自分に自信を持っていろんな事に挑戦する, 友だちと一緒に遊べるようになる, 人の話を最後まで聞けるようになる, 自分の気持ちを言葉で伝えられるようになる',
};

function parsed(text: string) {
  const result = parseSurveyRow(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

function errorOf(text: string) {
  const result = parseSurveyRow(text);
  if (result.ok) throw new Error('読み取れてしまった');
  return result.error;
}

describe('事前アンケートの9つのセル', () => {
  it('お困りごとはカテゴリの順、できるようになりたいことは区分の順に1列ずつ並ぶ', () => {
    expect(SURVEY_TROUBLE_COLUMNS.map((column) => column.category)).toEqual(TROUBLE_CATEGORIES.map((category) => category.id));
    expect(SURVEY_WANT_COLUMNS.map((column) => column.group)).toEqual([...WANT_GROUPS]);
    expect(SURVEY_COLUMN_COUNT).toBe(9);
  });

  it('選択肢の文言に区切りの「,」が含まれず、仮の文言も項目ごとに異なる', () => {
    const wantChoices = WANT_ITEMS.flatMap((item) => [item.text, wantToGoalText(item.text)]);
    for (const text of [...TROUBLE_ITEMS, ...wantChoices]) expect(text).not.toContain(',');
    expect(new Set(WANT_ITEMS.map((item) => wantToGoalText(item.text))).size).toBe(WANT_ITEMS.length);
  });

  it('フォームのすべての選択肢がマスタに一致する', () => {
    const { answers, skipped } = parsed(sheetCells(ALL_CHECKED));

    expect(answers.troubles).toEqual(TROUBLE_ITEMS);
    expect(skipped.troubles).toEqual([]);
    expect(skipped.wants).toEqual([]);
    // 区分ごとの列の順（運動→学習→生活→気持ち・対人）に、マスタの並びで読める。
    const wantsInSheetOrder = WANT_GROUPS.flatMap((group) => WANT_ITEMS.filter((item) => item.group === group));
    expect([...answers.wants, ...skipped.overLimit]).toEqual([
      ...wantsInSheetOrder.slice(0, COPM_RECORD_MAX).map((item) => item.id),
      ...wantsInSheetOrder.slice(COPM_RECORD_MAX).map((item) => wantToGoalText(item.text)),
    ]);
  });
});

describe('parseSurveyRow', () => {
  it('9つのセルを設問の並びで読み、マスタに照合する', () => {
    const result = parsed(sheetCells(answeredCells));

    expect(result.answers).toEqual({ troubles: [POSTURE, BALL], wants: ['w9', 'w23'] });
    expect(result.skipped).toEqual({ troubles: [], wants: [], overLimit: [] });
  });

  it('できるようになりたいことは、マスタの元の文言（「〜たい」）の回答も受ける', () => {
    const { answers } = parsed(sheetCells({ ...answeredCells, '①運動面': '球技が上手になりたい' }));
    expect(answers.wants).toEqual(['w9']);
  });

  it('引用符で囲まれたセル（スプレッドシートが改行・引用符を含むセルを囲む）を1つのセルとして読む', () => {
    const cells = sheetCells({ ...answeredCells, '②学習面': 'PLACEHOLDER' })
      .replace('PLACEHOLDER', '"字をきれいに書けるようになる,\n板書を写すのが間に合うようになる"');

    expect(parsed(cells).answers.wants).toEqual(['w9', 'w23', 'w12', 'w16']);
  });

  it('マスタに無い値は取り込まずに返す', () => {
    const { answers, skipped } = parsed(sheetCells({
      ...answeredCells,
      '③姿勢・身体の使い方': `${POSTURE}, 存在しない困りごと`,
      '①運動面': '球技が上手になる, ボールを蹴る・打つ',
    }));

    expect(answers.troubles).toEqual([POSTURE, BALL]);
    expect(answers.wants).toEqual(['w9']);
    expect(skipped.troubles).toEqual(['存在しない困りごと']);
    expect(skipped.wants).toEqual(['ボールを蹴る・打つ']);
  });

  it('セルの数が9つでない貼り付け、選ぶ位置がずれた貼り付け、2人分以上の貼り付けは止める', () => {
    const cells = sheetCells(answeredCells).split('\t');
    expect(errorOf('')).toMatch('回答が見つかりません');
    expect(errorOf(cells.slice(1).join('\t'))).toMatch('9つのセルをコピーしてください（貼り付けたセルは8個です）');
    expect(errorOf(['メール', ...cells].join('\t'))).toMatch('貼り付けたセルは10個です');
    // 左に1つずれて選ぶと（ほかの設問の列が先頭に入り、④気持ち・対人が外れる）、お困りごとが別のカテゴリの列に来る。
    expect(errorOf(['ほかの設問の回答', ...cells.slice(0, -1)].join('\t'))).toMatch('セルの位置がずれています');
    expect(errorOf(`${sheetCells(answeredCells)}\n${sheetCells(answeredCells)}`)).toMatch('1人分');
  });
});

describe('applySurveyAnswers', () => {
  const empty = parseStoredAssessmentData({});
  const answers: SurveyAnswers = { troubles: [POSTURE], wants: ['w9', 'w23'] };

  it('回答があった欄を置き換え、選んだ項目の仮の文言を候補つきで目標欄に足す', () => {
    const { data, goalsNotAdded, goalsNotNext } = applySurveyAnswers({ ...empty, troubles: [BALL], engagement: { dur: 2 } }, answers);

    expect(data.troubles).toEqual([POSTURE]);
    // 選んだ項目の行は、その候補を持つ（入力画面で薄く見せ、優先する領域の判定に使う）。
    expect(data.copm.map(({ text, wantId }) => ({ text, wantId }))).toEqual([
      { text: '球技が上手になる', wantId: 'w9' },
      { text: '公園の遊具で遊べるようになる', wantId: 'w23' },
    ]);
    // 取り込みの対象でない欄はコーチの入力のまま残す。
    expect(data.engagement).toEqual({ dur: 2 });
    expect(goalsNotAdded).toEqual([]);
    expect(goalsNotNext).toEqual([]);
  });

  it('回答の無い欄には触らない', () => {
    const manual = [emptyCopmGoal('縄跳びを跳べる')];
    const { data } = applySurveyAnswers({ ...empty, troubles: [BALL], copm: manual }, { troubles: [], wants: [] });

    expect(data.troubles).toEqual([BALL]);
    expect(data.copm).toEqual(manual);
  });

  it('8つまで目標欄に入れ、次の3か月の目標は先の4つにする', () => {
    const { answers: all } = parsed(sheetCells(ALL_CHECKED));
    const { data, goalsNotAdded, goalsNotNext } = applySurveyAnswers(empty, all);

    expect(data.copm).toHaveLength(COPM_RECORD_MAX);
    expect(data.copm.map((goal) => goal.continueNext)).toEqual([
      undefined, undefined, undefined, undefined, false, false, false, false,
    ]);
    expect(goalsNotNext).toEqual(data.copm.slice(4).map((goal) => goal.text));
    expect(goalsNotAdded).toEqual([]);
  });

  it('同じ文言の目標は重ねず、目標欄に空きが無ければ入れずに返す', () => {
    const manual = ['球技が上手になる', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((text, index) => ({
      ...emptyCopmGoal(text), continueNext: index < 4,
    }));
    const { data, goalsNotAdded } = applySurveyAnswers({ ...empty, copm: manual }, answers);

    expect(data.copm).toEqual(manual);
    expect(goalsNotAdded).toEqual(['公園の遊具で遊べるようになる']);
  });

  it('次の目標が4件あっても8件まで記録し、追加分は未選択にする', () => {
    const manual = ['球技が上手になる', 'a', 'b', 'c'].map((text) => emptyCopmGoal(text));
    const { data, goalsNotAdded, goalsNotNext } = applySurveyAnswers({ ...empty, copm: manual }, answers);
    expect(data.copm).toHaveLength(5);
    expect(data.copm[4]).toMatchObject({ text: '公園の遊具で遊べるようになる', continueNext: false });
    expect(goalsNotNext).toEqual(['公園の遊具で遊べるようになる']);
    expect(goalsNotAdded).toEqual([]);
  });

  it('置き換わる手入力があるときだけ知らせる', () => {
    expect(surveyReplacedFields(empty, answers)).toEqual([]);
    expect(surveyReplacedFields({ ...empty, troubles: [POSTURE] }, answers)).toEqual([]);
    expect(surveyReplacedFields({ ...empty, troubles: [BALL] }, answers)).toEqual(['troubles']);
    // 目標は空き行に足すだけで、コーチが入れた目標を置き換えない。
    expect(surveyReplacedFields({ ...empty, copm: [emptyCopmGoal('縄跳びを跳べる')] }, answers)).toEqual([]);
  });
});
