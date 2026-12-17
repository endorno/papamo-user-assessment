import {
  driveFolderBackfillResponseSchema,
  driveFolderBackfillStatusResponseSchema,
  type DriveFolderBackfillResponse,
} from '@papamo/shared';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import { GoogleDriveError } from '../services/google-drive';
import { createChild, createTestClient, onboard, request, testEnv } from '../test-utils/api-client';
import { FakeDrive } from '../test-utils/fake-drive';
import {
  callMaintenance,
  MAINTENANCE_TOKEN as TOKEN,
  maintenanceApi,
  maintenanceEnv,
  type MaintenanceApi,
} from '../test-utils/maintenance';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

async function backfill(api: MaintenanceApi, body: { after?: string | null; limit?: number }) {
  const response = await callMaintenance(api, '/drive-folders', { body });
  expect(response.status).toBe(200);
  return driveFolderBackfillResponseSchema.parse(await response.json());
}

/** 一巡するまで `next` をたどって呼ぶ（スクリプトと同じ）。止まったらそこで返す。 */
async function backfillAll(api: MaintenanceApi, limit = 2) {
  const responses: DriveFolderBackfillResponse[] = [];
  let after: string | null = null;
  for (let call = 0; call < 50; call += 1) {
    const response = await backfill(api, { after, limit });
    responses.push(response);
    if (response.stopped || response.remaining === 0) return responses;
    after = response.next;
  }
  throw new Error('一巡しませんでした。');
}

async function missingCount(api: MaintenanceApi) {
  const response = await callMaintenance(api, '/drive-folders');
  expect(response.status).toBe(200);
  return driveFolderBackfillStatusResponseSchema.parse(await response.json()).missing;
}

async function childFolderId(childId: string) {
  const row = await testEnv.DB.prepare('SELECT drive_folder_id AS id FROM children WHERE id = ?').bind(childId).first<{ id: string | null }>();
  return row?.id ?? null;
}

async function coachFolderId(coachId: string) {
  const row = await testEnv.DB.prepare('SELECT drive_folder_id AS id FROM coaches WHERE id = ?').bind(coachId).first<{ id: string | null }>();
  return row?.id ?? null;
}

/** Drive を使わない環境で登録した（フォルダの無い）お子さま。移行でまとめて登録したお子さまと同じ状態。 */
async function coachWithChildren(displayName: string, names: string[]) {
  const coach = await createTestClient();
  await onboard(coach, displayName);
  const children = [];
  for (const name of names) children.push(await createChild(coach, name));
  return { coach, children };
}

describe('保守用API：Googleドライブのフォルダをまとめて作る', () => {
  it('トークンが入っていない・短すぎる環境では、API が無いものとして 404 を返す', async () => {
    const api = maintenanceApi(new FakeDrive());
    expect((await callMaintenance(api, '/drive-folders', { env: testEnv })).status).toBe(404);
    expect((await callMaintenance(api, '/drive-folders', { env: { ...testEnv, MAINTENANCE_TOKEN: 'short' }, token: 'short' })).status).toBe(404);
  });

  it('トークンが違う・無い・コーチのログインのトークンでは 401 を返す', async () => {
    const drive = new FakeDrive();
    const api = maintenanceApi(drive);
    expect((await callMaintenance(api, '/drive-folders', { token: `${TOKEN}x` })).status).toBe(401);
    expect((await callMaintenance(api, '/drive-folders', { token: null })).status).toBe(401);
    expect((await callMaintenance(api, '/drive-folders', { token: 'x'.repeat(TOKEN.length) })).status).toBe(401);

    const coach = await createTestClient();
    expect((await callMaintenance(api, '/drive-folders', { token: coach.token, body: {} })).status).toBe(401);
    expect(drive.calls).toBe(0);
  });

  it('Googleドライブが設定されていない環境では 404 を返す', async () => {
    const api = maintenanceApi(null);
    expect((await callMaintenance(api, '/drive-folders')).status).toBe(404);
    expect((await callMaintenance(api, '/drive-folders', { body: {} })).status).toBe(404);
  });

  it('after と limit を検証する', async () => {
    const api = maintenanceApi(new FakeDrive());
    expect((await callMaintenance(api, '/drive-folders', { body: { limit: 0 } })).status).toBe(400);
    expect((await callMaintenance(api, '/drive-folders', { body: { limit: 26 } })).status).toBe(400);
    expect((await callMaintenance(api, '/drive-folders', { body: { after: '' } })).status).toBe(400);
  });

  it('フォルダの無いお子さまに、オーナーのコーチフォルダの下へフォルダを作る。アーカイブ中とフォルダのあるお子さまには触れない', async () => {
    const sato = await coachWithChildren('さとう', ['れん', 'あおい']);
    const suzuki = await coachWithChildren('すずき', ['ひなた']);
    const tanaka = await coachWithChildren('たなか', ['ゆい', 'そら']);
    const [archived, alreadyHasFolder] = tanaka.children;
    if (!archived || !alreadyHasFolder) throw new Error('お子さまを登録できませんでした。');
    await testEnv.DB.prepare('UPDATE children SET archived_at = ? WHERE id = ?').bind(new Date().toISOString(), archived.id).run();
    await testEnv.DB.prepare('UPDATE children SET drive_folder_id = ? WHERE id = ?').bind('folder-made-before', alreadyHasFolder.id).run();

    const drive = new FakeDrive();
    const api = maintenanceApi(drive);
    expect(await missingCount(api)).toBeGreaterThanOrEqual(3);

    // 2人ずつ、next をたどって一巡する。
    const responses = await backfillAll(api, 2);
    expect(responses.length).toBeGreaterThan(1);
    expect(responses.every((response) => response.stopped === null && response.results.every((result) => result.ok))).toBe(true);
    expect(responses.at(-1)?.remaining).toBe(0);
    expect(await missingCount(api)).toBe(0);

    for (const { coach, children } of [sato, suzuki]) {
      const coachFolder = await coachFolderId(coach.coachId);
      expect(coachFolder).not.toBeNull();
      expect(drive.shares).toContainEqual({ id: coachFolder, email: coach.email });
      for (const child of children) {
        const folder = drive.items.get((await childFolderId(child.id)) ?? '');
        expect(folder?.parents).toEqual([coachFolder]);
        expect(folder?.name).toBe(`CR12345_${child.name}ちゃん`);
      }
    }
    expect(await childFolderId(archived.id)).toBeNull();
    expect(await childFolderId(alreadyHasFolder.id)).toBe('folder-made-before');
    // オーナーのお子さまに作るものが無ければ、コーチフォルダも作らない。
    expect(await coachFolderId(tanaka.coach.coachId)).toBeNull();

    // もう一度流しても、作り直したり二重に作ったりしない。
    const before = drive.items.size;
    const again = await backfill(api, {});
    expect(again).toEqual({ results: [], next: null, remaining: 0, stopped: null });
    expect(drive.items.size).toBe(before);
  });

  it('作れなかったお子さまはとばして続け、流し直すとその分だけ作る', async () => {
    const { children } = await coachWithChildren('やまだ', ['かい', 'めい', 'りく']);
    const drive = new FakeDrive();
    let childFolderCreations = 0;
    drive.beforeOperation = (operation, parentId) => {
      // コーチフォルダ（保存先の直下）ではなく、お子さまのフォルダの最初の1つだけ失敗させる。
      if (operation !== 'createFolder' || parentId === drive.rootFolderId) return;
      childFolderCreations += 1;
      if (childFolderCreations === 1) throw new GoogleDriveError('create', 404, 'notFound');
    };
    const api = maintenanceApi(drive);

    const results = (await backfillAll(api, 25)).flatMap((response) => response.results);
    const failed = results.filter((result) => !result.ok);
    expect(failed).toEqual([{ childId: expect.any(String), ok: false, reason: 'unknown' }]);
    expect(results.filter((result) => result.ok).length).toBe(results.length - 1);
    expect(await missingCount(api)).toBe(1);

    const retried = await backfillAll(api, 25);
    expect(retried.flatMap((response) => response.results)).toEqual([{ childId: failed[0]?.childId, ok: true }]);
    for (const child of children) expect(await childFolderId(child.id)).not.toBeNull();
  });

  it('設定の問題・混雑では止め、止めたお子さまから同じ next でやり直せる', async () => {
    await coachWithChildren('いとう', ['なぎ', 'こはる']);
    const drive = new FakeDrive();
    const api = maintenanceApi(drive);
    const missing = await missingCount(api);

    drive.failWith = new GoogleDriveError('create', 403, 'insufficientFilePermissions');
    const setup = await backfill(api, { limit: 25 });
    expect(setup.stopped).toBe('setup');
    expect(setup.results).toEqual([{ childId: expect.any(String), ok: false, reason: 'setup' }]);
    expect(setup.next).toBeNull();
    expect(setup.remaining).toBe(missing);

    drive.failWith = new GoogleDriveError('create', 429);
    const busy = await backfill(api, { after: setup.next, limit: 25 });
    expect(busy.stopped).toBe('busy');
    expect(busy.results.map((result) => result.childId)).toEqual(setup.results.map((result) => result.childId));

    drive.failWith = null;
    const resumed = await backfillAll(api, 25);
    expect(resumed.at(-1)?.remaining).toBe(0);
    expect(await missingCount(api)).toBe(0);
  });

  it('ふだんの API はこれまでどおりコーチのログインで守られている', async () => {
    const api = maintenanceApi(new FakeDrive());
    const response = await api.fetch(new Request('https://example.com/api/children', {
      headers: { Authorization: `Bearer ${TOKEN}` },
    }), maintenanceEnv);
    expect(response.status).toBe(401);

    // 保守用の経路でも、決まった API 以外はログインの確認に回る。
    const unknown = await callMaintenance(api, '/unknown');
    expect(unknown.status).toBe(401);

    const coach = await createTestClient();
    expect((await request(coach, '/me')).status).toBe(200);
  });
});
