import { describe, expect, it } from 'vitest';
import { TROUBLE_ITEMS } from '../master/troubles';
import { EXERCISES, WANT_ITEMS } from '../master';

import {
  assessmentDataCompletedSchema,
  assessmentPatchRequestSchema,
  childCreateRequestSchema,
  childPatchRequestSchema,
  emptyCopmGoal,
  isNextCopmGoal,
  hasPartialCopmBaseline,
  TEXT_LIMITS,
  parseStoredAssessmentData,
  withCopmBaseline,
  withoutExtExerciseInput,
} from './assessment';

describe('アセスメント入力スキーマ', () => {
  it('目標は8件まで記録でき、次の3か月に選べる目標は4件まで', () => {
    const copm = Array.from({ length: 8 }, (_, index) => ({
      ...emptyCopmGoal(`目標${index}`), id: `goal-${index}`, continueNext: index < 4,
    }));
    const input = { data: { copm }, updatedAt: '2026-10-24T00:00:00.000Z' };
    expect(assessmentPatchRequestSchema.safeParse(input).success).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...input, data: { copm: [...copm, { ...emptyCopmGoal('9件目'), continueNext: false }] } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...input, data: { copm: copm.map((goal, index) => ({ ...goal, continueNext: index < 5 })) } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...input, data: { copm: copm.map((goal) => ({ ...goal, id: 'duplicate' })) } }).success).toBe(false);
    expect(isNextCopmGoal(emptyCopmGoal('旧データ'))).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...input, data: { copm: copm.map((goal) => ({ ...goal, continueNext: false })) } }).success).toBe(true);
  });
  it('子ども登録では性別を省くと「選ばない」になる', () => {
    expect(childCreateRequestSchema.parse({
      name: 'ひなた',
      honorific: 'san',
      gradeCode: 'e1',
      joinedMonth: '2026-09',
      memberNumber: 'CR12345',
    })).toMatchObject({ gender: 'unspecified' });
  });

  it('子ども登録では会員番号が必須で、「CR」＋半角数字だけを受け付け（桁数は問わない）、全角・小文字はそろえる', () => {
    const input = { name: 'ひなた', honorific: 'san', gradeCode: 'e1', joinedMonth: '2026-09' };
    expect(childCreateRequestSchema.safeParse(input).success).toBe(false);
    expect(childCreateRequestSchema.parse({ ...input, memberNumber: 'ｃｒ００１２３' })).toMatchObject({ memberNumber: 'CR00123' });
    expect(childCreateRequestSchema.parse({ ...input, memberNumber: 'CR0012' })).toMatchObject({ memberNumber: 'CR0012' });
    expect(childCreateRequestSchema.parse({ ...input, memberNumber: 'CR12345678' })).toMatchObject({ memberNumber: 'CR12345678' });
    expect(childCreateRequestSchema.safeParse({ ...input, memberNumber: 'CR12-34' }).success).toBe(false);
    expect(childCreateRequestSchema.safeParse({ ...input, memberNumber: 'CR1234A' }).success).toBe(false);
    expect(childPatchRequestSchema.parse({})).toEqual({});
    expect(childPatchRequestSchema.safeParse({ memberNumber: '12345678' }).success).toBe(false);
  });

  it('敬称は3種類だけを受け付け、性別とは独立して選べる', () => {
    expect(childCreateRequestSchema.safeParse({
      name: 'ひなた',
      honorific: 'none',
      gradeCode: 'e1',
      joinedMonth: '2026-09',
      memberNumber: 'CR12345',
    }).success).toBe(false);

    expect(childCreateRequestSchema.parse({
      name: 'ひなた',
      honorific: 'kun',
      gender: 'girl',
      gradeCode: 'e1',
      joinedMonth: '2026-09',
      memberNumber: 'CR12345',
    })).toMatchObject({ honorific: 'kun', gender: 'girl' });
  });

  it('暦に存在しない年月・日付を拒否する', () => {
    expect(childCreateRequestSchema.safeParse({
      name: 'ゆい',
      honorific: 'chan',
      gradeCode: 'e1',
      joinedMonth: '2026-13',
      memberNumber: 'CR12345',
    }).success).toBe(false);

    expect(childCreateRequestSchema.safeParse({
      name: 'ゆい',
      honorific: 'chan',
      gradeCode: 'e1',
      joinedMonth: '2026-09-01',
      memberNumber: 'CR12345',
    }).success).toBe(false);

    expect(assessmentPatchRequestSchema.safeParse({
      assessedOn: '2026-13-01',
      data: {},
      updatedAt: '2026-09-12T00:00:00.000Z',
    }).success).toBe(false);
  });

  it('種目に存在しない見えた動作と未知の種目キーを拒否する', () => {
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    expect(assessmentPatchRequestSchema.safeParse({
      ...base,
      data: { observations: { post: ['存在しない動作'] } },
    }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({
      ...base,
      data: { observations: { unknown: ['体が左右や前後に大きく揺れる'] } },
    }).success).toBe(false);
  });

  it('種目ごとのLv上限を超える値と、Lv0 未満の値を拒否する', () => {
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    // 上限は種目ごとに持つ。あしあとものまね・信号ゲームは20、ほかは30まで。
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { post: 30 } } }).success).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { post: 31 } } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { sacc: 20 } } }).success).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { sacc: 21 } } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { inhi: 21 } } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { post: 0 } } }).success).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { lv: { post: -1 } } }).success).toBe(false);
  });

  it('4・5種目目を閉じるとLv・見えた動作・自由記入をまとめて落とす', () => {
    const data = parseStoredAssessmentData({
      lv: { post: 5, sacc: 7, inhi: 3 },
      observations: { post: ['体が左右や前後に大きく揺れる'], sacc: ['目だけでなく頭ごと動かして探す'] },
      observationNotes: { post: '後進で振り返る', inhi: '合図より早い' },
    });

    const closed = withoutExtExerciseInput(data, false);
    expect(closed.lv).toEqual({ post: 5 });
    expect(closed.observations).toEqual({ post: ['体が左右や前後に大きく揺れる'] });
    expect(closed.observationNotes).toEqual({ post: '後進で振り返る' });
    // 開放したままなら何も変えない（同じ参照をそのまま返す）。
    expect(withoutExtExerciseInput(data, true)).toBe(data);
    // 元のオブジェクトは書き換えない。
    expect(data.lv.sacc).toBe(7);
  });

  it('文言が空の目標は下書きには保存でき、完了では前後の空白を落として1文字以上を求める', () => {
    const goal = { memo: '', performance: 5, satisfaction: 5, importance: 5 };
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { copm: [{ ...goal, text: '' }] } }).success).toBe(true);

    const completed = {
      lv: { post: 1, eyeh: 1, hand: 1 },
      observations: {},
      observationNotes: {},
      engagement: {},
      troubles: [],
    };
    expect(assessmentDataCompletedSchema.safeParse({ ...completed, copm: [{ ...goal, text: '　' }] }).success).toBe(false);
    expect(assessmentDataCompletedSchema.parse({ ...completed, copm: [{ ...goal, text: ' 縄跳びを跳べる　' }] }).copm[0]?.text)
      .toBe('縄跳びを跳べる');
  });

  it('前回の点数（ツール導入前）は下書きでは片方だけ保存でき、完了では両方を求める', () => {
    const goal = { text: '縄跳びを跳べる', memo: '', performance: 5, satisfaction: 5, importance: 5 };
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { copm: [{ ...goal, baseline: { performance: 4 } }] } }).success).toBe(true);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { copm: [{ ...goal, baseline: { performance: 11 } }] } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { copm: [{ ...goal, baseline: { importance: 4 } }] } }).success).toBe(false);

    const completed = {
      lv: { post: 1, eyeh: 1, hand: 1 },
      observations: {},
      observationNotes: {},
      engagement: {},
      troubles: [],
    };
    expect(assessmentDataCompletedSchema.safeParse({ ...completed, copm: [{ ...goal, baseline: { performance: 4 } }] }).success).toBe(false);
    expect(assessmentDataCompletedSchema.safeParse({ ...completed, copm: [{ ...goal, baseline: { performance: 4, satisfaction: 3 } }] }).success).toBe(true);
  });

  it('前回の点数を両方とも空にすると、前回の点数ごと外す', () => {
    const goal = withCopmBaseline(emptyCopmGoal('縄跳びを跳べる'), 'performance', 4);
    expect(goal.baseline).toEqual({ performance: 4 });
    expect(hasPartialCopmBaseline(goal)).toBe(true);

    const both = withCopmBaseline(goal, 'satisfaction', 3);
    expect(both.baseline).toEqual({ performance: 4, satisfaction: 3 });
    expect(hasPartialCopmBaseline(both)).toBe(false);

    const cleared = withCopmBaseline(withCopmBaseline(both, 'performance', undefined), 'satisfaction', undefined);
    expect(cleared).toEqual(emptyCopmGoal('縄跳びを跳べる'));
    expect('baseline' in cleared).toBe(false);
    expect(hasPartialCopmBaseline(cleared)).toBe(false);
  });

  it('自由記入欄は入力欄と同じ上限で検証する', () => {
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    const within = (data: Record<string, unknown>) => assessmentPatchRequestSchema.safeParse({ ...base, data }).success;
    expect(within({ observationNotes: { post: 'あ'.repeat(TEXT_LIMITS.observationNote) } })).toBe(true);
    expect(within({ observationNotes: { post: 'あ'.repeat(TEXT_LIMITS.observationNote + 1) } })).toBe(false);
  });

  it('選択式の配列に同じ値が重複していると拒否する', () => {
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    const accepts = (data: Record<string, unknown>) => assessmentPatchRequestSchema.safeParse({ ...base, data }).success;
    expect(accepts({ troubles: [TROUBLE_ITEMS[0]!, TROUBLE_ITEMS[0]!] })).toBe(false);
    const observation = EXERCISES[0]!.observations[0]!.text;
    expect(accepts({ observations: { [EXERCISES[0]!.key]: [observation, observation] } })).toBe(false);
  });

  it('選んだ候補は目標の行ごとに持ち、マスタに無い id と、回の単位の選択（wants）は受け付けない', () => {
    const base = { updatedAt: '2026-09-12T00:00:00.000Z' };
    const goal = emptyCopmGoal('前とびを10回続けて跳べる', 'w1');
    expect(goal.wantId).toBe('w1');
    expect(emptyCopmGoal('自由に書いた目標')).not.toHaveProperty('wantId');
    expect(assessmentPatchRequestSchema.parse({ ...base, data: { copm: [goal] } }).data.copm?.[0]?.wantId).toBe('w1');
    // w10 は w9 に統合した欠番。
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { copm: [{ ...goal, wantId: 'w10' }] } }).success).toBe(false);
    expect(assessmentPatchRequestSchema.safeParse({ ...base, data: { wants: [WANT_ITEMS[0]!.id] } }).success).toBe(false);
  });
});
