import { describe, expect, it } from 'vitest';

import { addDays } from './date';
import { assessmentProgress, lastDueAssessedOn, scheduleStateOf, stateOf } from './status';

describe('一覧の状態判定', () => {
  it('到達を選んだ種目と、困りごとの入力を数える', () => {
    const result = stateOf(
      {
        archivedAt: null,
        assessments: [
          {
            status: 'draft',
            assessedOn: '2026-09-01',
            unlockExt: false,
            lv: { post: 1, eyeh: 1, hand: 1 },
            troubles: ['困りごと'],
          },
        ],
      },
      '2026-09-02',
    );

    expect(result).toMatchObject({ key: 'draft', filled: 4, total: 4 });
  });

  it('完了アセスメントから次回予定日を判定する', () => {
    const result = stateOf(
      {
        archivedAt: null,
        assessments: [
          {
            status: 'done',
            assessedOn: '2026-06-01',
            unlockExt: false,
            lv: { post: 1, eyeh: 1, hand: 1 },
            troubles: [],
          },
        ],
      },
      '2026-09-01',
    );

    expect(result).toMatchObject({ key: 'due', daysLeft: 0 });
  });

  it('4・5種目目を開放した回は必要な項目数が増える', () => {
    const base = {
      status: 'draft' as const,
      assessedOn: '2026-09-01',
      troubles: [],
    };
    expect(assessmentProgress({ ...base, unlockExt: false, lv: {} })).toEqual({ filled: 0, total: 4 });
    expect(assessmentProgress({ ...base, unlockExt: true, lv: {} })).toEqual({ filled: 0, total: 6 });
    expect(assessmentProgress({
      ...base,
      unlockExt: true,
      lv: { post: 3, eyeh: 0, hand: -1, sacc: 2, inhi: 1 },
      troubles: ['よく物にぶつかる・つまずく'],
    })).toEqual({ filled: 6, total: 6 });
  });

  it('アーカイブ中の子どもは状態を持たない', () => {
    expect(stateOf({ archivedAt: '2026-09-01T00:00:00.000Z', assessments: [] })).toBeNull();
  });

  it('アセスメントがなければ初回未実施として扱う', () => {
    expect(stateOf({ archivedAt: null, assessments: [] }, '2026-09-01'))
      .toMatchObject({ key: 'first', order: 1 });
  });

  it('予定日を過ぎた回は超過日数つきで返す', () => {
    const result = stateOf(
      {
        archivedAt: null,
        assessments: [
          {
            status: 'done',
            assessedOn: '2026-01-10',
            unlockExt: false,
            lv: { post: 1, eyeh: 1, hand: 1 },
            troubles: [],
          },
        ],
      },
      '2026-05-10',
    );

    expect(result).toMatchObject({ key: 'due', daysLeft: -30 });
    expect(result?.label).toBe('予定日を30日過ぎています');
  });

  it('完了回が複数あるときは実施日がいちばん新しい回を見る', () => {
    const done = (assessedOn: string) => ({
      status: 'done' as const,
      assessedOn,
      unlockExt: false,
      lv: {},
      troubles: [],
    });
    const result = stateOf(
      { archivedAt: null, assessments: [done('2026-06-01'), done('2026-03-01')] },
      '2026-06-02',
    );

    expect(result).toMatchObject({ key: 'ok', dueDate: '2026-09-01' });
  });
});

describe('予定に対する状態（管理画面）', () => {
  const draft = { status: 'draft' as const, assessedOn: '2026-09-01', unlockExt: false, lv: { post: 3 }, troubles: [] };

  it('入力中の回があっても、完了回が無ければ初回未実施にする', () => {
    expect(stateOf({ archivedAt: null, assessments: [draft] }, '2026-09-01')).toMatchObject({ key: 'draft' });
    expect(scheduleStateOf({ archivedAt: null, assessments: [draft] }, '2026-09-01'))
      .toEqual({ key: 'first', label: '初回アセスメント未実施', order: 1 });
  });

  it('入力中の次の回があっても、直近の完了回の予定日で判定する', () => {
    const done = { status: 'done' as const, assessedOn: '2026-06-01' };
    expect(scheduleStateOf({ archivedAt: null, assessments: [done, draft] }, '2026-08-25'))
      .toMatchObject({ key: 'due', daysLeft: 7 });
    expect(scheduleStateOf({ archivedAt: null, assessments: [done, draft] }, '2026-07-01'))
      .toMatchObject({ key: 'ok', dueDate: '2026-09-01' });
  });

  it('アーカイブ中の子どもは状態を持たない', () => {
    expect(scheduleStateOf({ archivedAt: '2026-09-01T00:00:00.000Z', assessments: [draft] })).toBeNull();
  });
});

describe('「次回が近い」になる実施日の上限', () => {
  // 月末の切り詰め（11/30 → 2/28）やうるう年をまたいでも、scheduleStateOf と同じ判定になることを1日ずつ確かめる。
  it.each(['2026-05-17', '2026-02-14', '2027-02-14', '2028-02-15', '2026-12-31', '2026-03-03'])('今日が %s のとき', (today) => {
    const cutoff = lastDueAssessedOn(today);
    for (let offset = -200; offset <= 0; offset += 1) {
      const assessedOn = addDays(today, offset);
      const state = scheduleStateOf({ archivedAt: null, assessments: [{ status: 'done', assessedOn }] }, today);
      expect({ assessedOn, due: assessedOn <= cutoff }).toEqual({ assessedOn, due: state?.key === 'due' });
    }
  });
});
