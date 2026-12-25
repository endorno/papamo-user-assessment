import { assessmentCreateResponseSchema, assessmentResponseSchema } from '@papamo/shared';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createChild, createTestClient, onboard, request, testEnv, type TestClient } from '../test-utils/api-client';
import { FakeSheets } from '../test-utils/fake-sheets';
import { callMaintenance, maintenanceApi } from '../test-utils/maintenance';
import { ASSESSMENT_TAB, exportAnalytics, GOAL_TAB, INFO_TAB, runAnalyticsExport } from './analytics-sheet';
import { createSpreadsheetClient, sheetDate } from './google-sheets';

const ORIGIN = 'https://assessment.example.com';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('UPDATE assessments SET prev_assessment_id = NULL'),
    testEnv.DB.prepare('DELETE FROM reports'),
    testEnv.DB.prepare('DELETE FROM assessments'),
    testEnv.DB.prepare('DELETE FROM children'),
  ]);
});

const run = (sheets: FakeSheets) => exportAnalytics(testEnv, createSpreadsheetClient(sheets.send, 'sheet-id'), ORIGIN);

async function saveDraft(client: TestClient, assessmentId: string, updatedAt: string, assessedOn: string, data: object) {
  const response = await request(client, `/assessments/${assessmentId}`, {
    method: 'PATCH',
    body: JSON.stringify({ assessedOn, data, updatedAt }),
  });
  expect(response.status).toBe(200);
  return assessmentResponseSchema.parse(await response.json()).assessment;
}

async function startAssessment(client: TestClient, childId: string) {
  const response = await request(client, `/children/${childId}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) });
  expect(response.status).toBe(201);
  return assessmentCreateResponseSchema.parse(await response.json()).assessment;
}

async function complete(client: TestClient, childId: string, assessedOn: string, data: object) {
  const created = await startAssessment(client, childId);
  const saved = await saveDraft(client, created.id, created.updatedAt, assessedOn, data);
  const response = await request(client, `/assessments/${created.id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ updatedAt: saved.updatedAt }),
  });
  expect(response.status).toBe(200);
  return created.id;
}

const goal = (id: string, text: string, performance: number, satisfaction: number, extra = {}) => (
  { id, text, memo: 'メモは載せない', performance, satisfaction, importance: 8, ...extra }
);
const lv = { post: 3, eyeh: 0, hand: 5 };

describe('集計用シートへの書き出し', () => {
  it('過去の回も含めて、アセスメントと目標を1行ずつ、同じアセスメントIDとお子さまIDで載せる', async () => {
    const coach = await createTestClient();
    await onboard(coach, 'さとう');
    // 兄弟は会員番号が同じことがある。
    const older = await createChild(coach, 'れん', 'CR555');
    const younger = await createChild(coach, 'あおい', 'CR555');
    const first = await complete(coach, older.id, '2026-09-01', {
      lv,
      engagement: { dur: 0, sup: 4 },
      troubles: ['ボタンやひも結びが苦手', '忘れ物・なくし物が多い'],
      copm: [
        goal('g1', '=縄跳びを10回跳ぶ', 3, 4, { baseline: { performance: 1, satisfaction: 2 } }),
        goal('g2', '字を書く', 9, 9, { continueNext: false }),
      ],
    });
    const second = await complete(coach, older.id, '2026-12-01', {
      lv,
      copm: [goal('g1', '=縄跳びを10回跳ぶ', 6, 3), goal('g3', '自転車に乗る', 2, 2)],
    });
    const sibling = await complete(coach, younger.id, '2026-12-02', { lv });

    const sheets = new FakeSheets();
    expect(await run(sheets)).toEqual({ assessments: 3, goals: 4, skipped: 0 });

    const assessments = sheets.records(ASSESSMENT_TAB);
    expect(assessments.map((row) => [row['アセスメントID'], row['お子さまID'], row['会員番号'], row['何回目'], row['最新の回']])).toEqual([
      [first, older.id, 'CR555', 1, 'いいえ'],
      [second, older.id, 'CR555', 2, 'はい'],
      [sibling, younger.id, 'CR555', 1, 'はい'],
    ]);
    expect(assessments[0]).toMatchObject({
      実施日: sheetDate('2026-09-01'),
      実施コーチ名: 'さとうコーチ',
      実施コーチアドレス: coach.email,
      在籍: '在籍中',
      お子さまの詳細ページ: `${ORIGIN}/children/${older.id}`,
      レポート: `${ORIGIN}/reports/${first}`,
      'ラインウォーク Lv': 3,
      // Lv0（実施不可）は 0、未開放の種目は空欄。
      'お手玉キャッチ Lv': 0,
      '信号ゲーム Lv': '',
      '参加の持続（1〜5）': 1,
      '必要な支援（1〜5）': 5,
      '課題への向かい方（1〜5）': '',
      お困りごとの数: 2,
      'お困りごと：日常生活・生活習慣': 'ボタンやひも結びが苦手\n忘れ物・なくし物が多い',
      'お困りごと：落ち着き・切り替え': '',
    });

    const goals = sheets.records(GOAL_TAB);
    expect(goals.map((row) => [
      row['アセスメントID'], row['お子さまID'], row['目標の番号'], row['目標'], row['遂行度（前回）'], row['遂行度（今回）'], row['遂行度（差）'],
      row['満足度（前回）'], row['満足度（今回）'], row['満足度（差）'], row['次の3か月の目標'],
    ])).toEqual([
      [first, older.id, 1, '=縄跳びを10回跳ぶ', 1, 3, 2, 2, 4, 2, 'はい'],
      [first, older.id, 2, '字を書く', '', 9, '', '', 9, '', 'いいえ'],
      [second, older.id, 1, '=縄跳びを10回跳ぶ', 3, 6, 3, 4, 3, -1, 'はい'],
      [second, older.id, 2, '自転車に乗る', '', 2, '', '', 2, '', 'はい'],
    ]);

    // 日付は日付の表示にし、「=」で始まる文言を数式にしない。
    for (const title of [ASSESSMENT_TAB, GOAL_TAB]) {
      expect(sheets.tabs.get(title)?.dateColumns).toEqual([sheets.values(title)[0]!.indexOf('実施日')]);
    }
    const writes = sheets.urls.filter((_, index) => sheets.operations[index] === 'sheets_write');
    expect(writes.every((url) => url.endsWith('valueInputOption=RAW'))).toBe(true);
    // お子さまの名前・共有コード・目標のメモは載せない。
    const everything = JSON.stringify([...sheets.tabs.values()].map((tab) => tab.cells));
    for (const secret of ['れん', 'あおい', older.shareCode, 'メモは載せない']) expect(everything).not.toContain(secret);
  });

  it('入力中の回と、レポートに反映していない変更は載せない', async () => {
    const coach = await createTestClient();
    await onboard(coach);
    const child = await createChild(coach, 'そら');
    const id = await complete(coach, child.id, '2026-09-01', { lv });
    const detail = assessmentResponseSchema.parse(await (await request(coach, `/assessments/${id}`)).json()).assessment;
    await saveDraft(coach, id, detail.updatedAt, '2026-09-02', { lv: { ...lv, post: 20 } });
    const drafting = await createChild(coach, 'うみ');
    await startAssessment(coach, drafting.id);

    const sheets = new FakeSheets();
    await run(sheets);
    expect(sheets.records(ASSESSMENT_TAB)).toHaveLength(1);
    expect(sheets.records(ASSESSMENT_TAB)[0]).toMatchObject({ 'ラインウォーク Lv': 3, 実施日: sheetDate('2026-09-01') });
  });

  it('書き直すと減った分の行を消し、ほかのタブには触れない', async () => {
    const coach = await createTestClient();
    await onboard(coach);
    const kept = await createChild(coach, 'そら');
    const removed = await createChild(coach, 'うみ');
    await complete(coach, kept.id, '2026-09-01', { lv, copm: [goal('a', '残る', 1, 1)] });
    const gone = await complete(coach, removed.id, '2026-09-01', { lv, copm: [goal('b', '消える', 1, 1)] });
    const sheets = new FakeSheets();
    await run(sheets);
    sheets.tabs.set('SVの集計', { sheetId: 99, rowCount: 1, columnCount: 1, cells: [['メモ']], dateColumns: [] });

    await testEnv.DB.batch([
      testEnv.DB.prepare('DELETE FROM reports WHERE assessment_id = ?').bind(gone),
      testEnv.DB.prepare('DELETE FROM assessments WHERE id = ?').bind(gone),
    ]);
    await run(sheets);
    expect(sheets.records(ASSESSMENT_TAB)).toHaveLength(1);
    expect(sheets.records(GOAL_TAB).map((row) => row['目標'])).toEqual(['残る']);
    expect(sheets.values('SVの集計')).toEqual([['メモ']]);
    expect(sheets.tabs.size).toBe(4);
  });

  it('1回の読み書きの件数を超えても、すべての行を重ねずに載せる', async () => {
    const coach = await createTestClient();
    await onboard(coach);
    const child = await createChild(coach, 'そら');
    const id = await complete(coach, child.id, '2026-09-01', { lv, copm: Array.from({ length: 4 }, (_, index) => goal(`g${index}`, `目標${index}`, 1, 1)) });
    const total = 401;
    await testEnv.DB.batch(Array.from({ length: total - 1 }, (_, index) => testEnv.DB.prepare(
      `INSERT INTO assessments (id, child_id, seq_no, status, assessed_on, coach_id, unlock_ext, master_version, data, revision, mutation_id, created_at, updated_at, completed_at)
       SELECT id || ?, child_id, ?, status, assessed_on, coach_id, unlock_ext, master_version, data, revision, mutation_id, created_at, updated_at, completed_at
       FROM assessments WHERE id = ?`,
    ).bind(`-${String(index).padStart(4, '0')}`, index + 2, id)));

    const sheets = new FakeSheets();
    expect(await run(sheets)).toEqual({ assessments: total, goals: total * 4, skipped: 0 });
    const goals = sheets.records(GOAL_TAB);
    expect(goals).toHaveLength(total * 4);
    expect(new Set(goals.map((row) => `${String(row['アセスメントID'])}/${String(row['目標の番号'])}`)).size).toBe(total * 4);
    expect(sheets.records(ASSESSMENT_TAB).filter((row) => row['最新の回'] === 'はい')).toHaveLength(1);
  });

  it('読めない回はとばして続け、件数をシートに出す', async () => {
    const coach = await createTestClient();
    await onboard(coach);
    const broken = await complete(coach, (await createChild(coach, 'そら')).id, '2026-09-01', { lv });
    await complete(coach, (await createChild(coach, 'うみ')).id, '2026-09-01', { lv });
    await testEnv.DB.batch([
      testEnv.DB.prepare('UPDATE reports SET assessment_input = NULL WHERE assessment_id = ?').bind(broken),
      testEnv.DB.prepare("UPDATE assessments SET data = '{}' WHERE id = ?").bind(broken),
    ]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sheets = new FakeSheets();
    expect(await run(sheets)).toEqual({ assessments: 1, goals: 0, skipped: 1 });
    expect(log.mock.calls.flat().join()).toContain(broken);
    log.mockRestore();
    expect(sheets.records(INFO_TAB)).toContainEqual({ 項目: '読み取れず載せていないアセスメントの件数', 内容: 1 });
  });

  it('途中で失敗したら「最終更新」を書かずに失敗にする', async () => {
    const sheets = new FakeSheets();
    sheets.failOn = 'sheets_write';
    await expect(run(sheets)).rejects.toThrow('sheets_write');
    expect(sheets.tabs.has(INFO_TAB)).toBe(false);
  });

  it('ローカルで設定を上書きしていないとき（本番の値のまま）は書き出さない', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('送ってはいけない'));
    expect(await runAnalyticsExport({
      ...testEnv, APP_ENV: 'local', ANALYTICS_SPREADSHEET_ID: 'production-sheet', APP_ORIGIN: 'https://user-assessment.heyasupo-lab.com',
    })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('スプレッドシートを設定していない環境では何もしない', async () => {
    const env = { ...testEnv, ANALYTICS_SPREADSHEET_ID: '' };
    expect(await runAnalyticsExport(env)).toBeNull();
    const response = await callMaintenance(maintenanceApi(), '/analytics-sheet', {
      body: {},
      env: { ...env, MAINTENANCE_TOKEN: 'maintenance-token-for-tests-0123456789' },
    });
    expect(response.status).toBe(404);
  });
});
