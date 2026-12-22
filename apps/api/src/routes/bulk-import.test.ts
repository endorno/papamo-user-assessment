import {
  CHILD_BULK_IMPORT_MAX_ROWS,
  childBulkImportResponseSchema,
  childrenResponseSchema,
  coachBulkImportResponseSchema,
  generateShareCode,
  MAX_ACTIVE_CHILDREN_PER_COACH,
  meResponseSchema,
  type ChildBulkImportCells,
} from '@papamo/shared';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Env } from '../env';
import { createChild, createTestClient, onboard, request, testEnv, type TestClient } from '../test-utils/api-client';
import { callMaintenance, maintenanceApi, maintenanceEnv } from '../test-utils/maintenance';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

const api = maintenanceApi();

/** メニュー構築サイトでアカウントを作っただけの（まだこのツールにログインしていない）コーチ。 */
function newCoachCells(displayName: string) {
  const id = crypto.randomUUID();
  return { id, email: `${id}@Example.com`, displayName };
}

async function importCoaches(coaches: { id: string; email: string; displayName: string }[], dryRun = false) {
  const response = await callMaintenance(api, '/coaches', { body: { dryRun, coaches } });
  expect(response.status).toBe(200);
  return coachBulkImportResponseSchema.parse(await response.json()).results;
}

/** 取り込みを行う管理者。ログインして表示名を登録し、許可リストに入っている。 */
async function adminActor() {
  const admin = await createTestClient({ admin: true });
  await onboard(admin, '事務局');
  const env: Env = { ...maintenanceEnv, ADMIN_USER_EMAILS: admin.email };
  return { admin, env };
}

async function importChildren(
  { admin, env }: { admin: TestClient; env: Env },
  children: ChildBulkImportCells[],
  dryRun = false,
) {
  const response = await callMaintenance(api, '/children', { env, body: { dryRun, actorEmail: admin.email, children } });
  expect(response.status).toBe(200);
  return childBulkImportResponseSchema.parse(await response.json()).results;
}

function childCells(ownerEmail: string, overrides: Partial<ChildBulkImportCells> = {}): ChildBulkImportCells {
  return {
    memberNumber: '12345',
    name: 'はると',
    honorific: 'くん',
    gender: '',
    grade: '小1',
    joinedMonth: '2025/4',
    ownerEmail,
    memberEmails: '',
    ...overrides,
  };
}

async function coachRow(coachId: string) {
  return testEnv.DB.prepare('SELECT email, display_name AS displayName, updated_at AS updatedAt FROM coaches WHERE id = ?')
    .bind(coachId)
    .first<{ email: string; displayName: string | null; updatedAt: string }>();
}

async function linksOf(childId: string) {
  const { results } = await testEnv.DB.prepare('SELECT coach_id AS coachId, role FROM child_coaches WHERE child_id = ? ORDER BY role DESC, coach_id')
    .bind(childId)
    .all<{ coachId: string; role: string }>();
  return results;
}

async function auditOf(childId: string) {
  const { results } = await testEnv.DB.prepare(`SELECT action, actor_coach_id AS actorCoachId, target_coach_id AS targetCoachId
    FROM admin_audit_logs WHERE child_id = ? ORDER BY action`)
    .bind(childId)
    .all<{ action: string; actorCoachId: string; targetCoachId: string }>();
  return results;
}

async function ownedChildCount(coachId: string) {
  const row = await testEnv.DB.prepare(`SELECT count(*) AS total FROM child_coaches WHERE coach_id = ? AND role = 'owner'`)
    .bind(coachId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

const shareCode = () => generateShareCode(crypto.getRandomValues(new Uint8Array(8)));

/** 上限の確認用に、お子さまと担当の行だけを直接入れる（API で100名登録すると遅いため）。 */
async function fillUpToLimit(coachId: string) {
  const now = new Date().toISOString();
  await testEnv.DB.batch(Array.from({ length: MAX_ACTIVE_CHILDREN_PER_COACH }, (_, index) => {
    const id = crypto.randomUUID();
    return [
      testEnv.DB.prepare(`INSERT INTO children (id, share_code, owner_share_code, created_by, name, honorific, gender,
        grade_code, grade_base_year, joined_month, ext_unlocked, archived_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'chan', 'unspecified', 'k2', 2026, '2026-01', 0, NULL, ?, ?)`)
        .bind(id, shareCode(), shareCode(), coachId, `上限${index}`, now, now),
      testEnv.DB.prepare(`INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, 'owner', ?)`)
        .bind(id, coachId, now),
    ];
  }).flat());
}

describe('保守用API：コーチの一括登録', () => {
  it('表示名つきで登録し、指定があれば登録済みのコーチの表示名も上書きする（最終利用は変えない）。dryRun では書き込まない', async () => {
    const fresh = newCoachCells('さとうコーチ');
    const loggedIn = await createTestClient();
    expect((await request(loggedIn, '/me')).status).toBe(200);
    const named = await createTestClient();
    await onboard(named, 'すずき');
    const same = await createTestClient();
    await onboard(same, 'いとう');
    const keep = await createTestClient();
    await onboard(keep, 'かとう');
    const before = await Promise.all([loggedIn, named].map((client) => coachRow(client.coachId)));
    const rows = [
      fresh,
      { id: loggedIn.coachId, email: loggedIn.email, displayName: 'たなか' },
      { id: named.coachId, email: named.email, displayName: 'すずき花子' },
      { id: same.coachId, email: same.email, displayName: 'いとうコーチ' },
      { id: keep.coachId, email: keep.email, displayName: '' },
      { id: 'not-a-user-id', email: 'yamada', displayName: '' },
      { ...fresh, displayName: 'さとう（2行目）' },
    ];
    const statuses = ['new', 'named', 'renamed', 'unchanged', 'unchanged', 'error', 'error'];

    const planned = await importCoaches(rows, true);
    expect(planned.map((result) => result.status)).toEqual(statuses);
    expect(planned[5]?.error).toContain('ユーザーIDの形が正しくありません');
    expect(planned[6]?.error).toContain('1行にまとめてください');
    expect(await coachRow(fresh.id)).toBeNull();
    expect((await coachRow(loggedIn.coachId))?.displayName).toBeNull();
    expect((await coachRow(named.coachId))?.displayName).toBe('すずき');

    const imported = await importCoaches(rows);
    expect(imported.map((result) => result.status)).toEqual(statuses);
    expect(await coachRow(fresh.id)).toMatchObject({ email: fresh.email.toLowerCase(), displayName: 'さとう' });
    expect(await coachRow(loggedIn.coachId)).toEqual({ ...before[0], displayName: 'たなか' });
    expect(await coachRow(named.coachId)).toEqual({ ...before[1], displayName: 'すずき花子' });
    expect((await coachRow(same.coachId))?.displayName).toBe('いとう');
    expect((await coachRow(keep.coachId))?.displayName).toBe('かとう');

    // 流し直しても変わらない。
    expect((await importCoaches(rows.slice(0, 5))).map((result) => result.status)).toEqual(Array(5).fill('unchanged'));
  });

  it('表示名が空なら、新しいコーチ・表示名の無いコーチは登録しない（担当にできないため）', async () => {
    const fresh = newCoachCells('');
    const loggedIn = await createTestClient();
    expect((await request(loggedIn, '/me')).status).toBe(200);

    const results = await importCoaches([fresh, { id: loggedIn.coachId, email: loggedIn.email, displayName: ' ' }]);
    expect(results).toEqual([
      { status: 'error', error: expect.stringContaining('新しく登録するコーチには表示名を入れてください') },
      { status: 'error', error: expect.stringContaining('まだ表示名を登録していない') },
    ]);
    expect(await coachRow(fresh.id)).toBeNull();
  });

  it('同じメールアドレスのコーチは作らない（別の ID で登録済み・同じ取り込みの中の重なり）。dryRun でも止める', async () => {
    const existing = await createTestClient();
    await onboard(existing, 'もとの');
    const recreated = { id: crypto.randomUUID(), email: existing.email.toUpperCase(), displayName: 'つくりなおし' };
    const twin = newCoachCells('ふたご');
    const rows = [recreated, twin, { ...newCoachCells('ふたご2'), email: twin.email }];

    for (const dryRun of [true, false]) {
      const results = await importCoaches(rows, dryRun);
      expect(results.map((result) => result.status)).toEqual(['error', 'new', 'error']);
      expect(results[0]?.error).toContain(`別のユーザーID（${existing.coachId}）`);
      expect(results[2]?.error).toContain('1行にまとめてください');
    }
    expect(await coachRow(recreated.id)).toBeNull();
    expect((await coachRow(existing.coachId))?.displayName).toBe('もとの');
    const twins = await testEnv.DB.prepare('SELECT count(*) AS total FROM coaches WHERE lower(email) = ?')
      .bind(twin.email.toLowerCase())
      .first<{ total: number }>();
    expect(twins?.total).toBe(1);
  });

  it('取り込んだコーチは、初めてログインしたときにオンボーディングを出さずに使える', async () => {
    const cells = newCoachCells('いとう');
    await importCoaches([cells]);

    const coach = await createTestClient({ coachId: cells.id, email: cells.email.toLowerCase() });
    const me = meResponseSchema.parse(await (await request(coach, '/me')).json());
    expect(me.displayName).toBe('いとう');
    expect((await request(coach, '/children')).status).toBe(200);
  });

  it('送る形が違えば 400 を返す', async () => {
    expect((await callMaintenance(api, '/coaches', { body: { coaches: [newCoachCells('a')] } })).status).toBe(400);
    expect((await callMaintenance(api, '/coaches', { body: { dryRun: true, coaches: [] } })).status).toBe(400);
  });
});

describe('保守用API：お子さまの一括登録', () => {
  it('取り込みを行う管理者を確かめる（管理者でない・ログインしていないなら 400）', async () => {
    const { env } = await adminActor();
    const coach = await createTestClient();
    await onboard(coach);
    const rows = [childCells(coach.email)];
    for (const actorEmail of [coach.email, 'nobody@example.com']) {
      const response = await callMaintenance(api, '/children', { env, body: { dryRun: true, actorEmail, children: rows } });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: 'validation', message: expect.stringContaining('管理者') } });
    }
    const tooMany = Array.from({ length: CHILD_BULK_IMPORT_MAX_ROWS + 1 }, () => rows[0]);
    expect((await callMaintenance(api, '/children', { env, body: { dryRun: true, actorEmail: 'x', children: tooMany } })).status).toBe(400);
  });

  it('管理者の代理登録として登録し、オーナーとほかの担当を付けて記録を残す。dryRun では書き込まない', async () => {
    const actor = await adminActor();
    const ownerCells = newCoachCells('さとう');
    const memberCells = newCoachCells('すずき');
    await importCoaches([ownerCells, memberCells]);
    const loggedInMember = await createTestClient();
    await onboard(loggedInMember, 'たなか');
    const ownerEmail = ownerCells.email.toUpperCase();
    const rows = [
      childCells(ownerEmail, { memberEmails: `${memberCells.email}、${loggedInMember.email}` }),
      childCells(ownerEmail, { name: 'ゆい', honorific: 'ちゃん', gender: '女の子', grade: '年長', joinedMonth: '2024年10月' }),
      childCells(ownerEmail, { name: 'そら', grade: '未就園' }),
      childCells('unknown@example.com', { name: 'かい', memberEmails: 'missing@example.com' }),
      childCells(ownerEmail, { memberNumber: 'CR12345' }),
    ];

    const planned = await importChildren(actor, rows, true);
    expect(planned.map(({ status, addedMembers }) => ({ status, addedMembers }))).toEqual([
      { status: 'new', addedMembers: 2 },
      { status: 'new', addedMembers: 0 },
      { status: 'error', addedMembers: 0 },
      { status: 'error', addedMembers: 0 },
      { status: 'error', addedMembers: 0 },
    ]);
    expect(planned[0]?.memberNumber).toBe('CR12345');
    expect(planned[2]?.error).toContain('学年は');
    expect(planned[3]?.error).toContain('オーナーのメールアドレス（unknown@example.com）のコーチがいません');
    expect(planned[3]?.error).toContain('ほかの担当のメールアドレス（missing@example.com）のコーチがいません');
    expect(planned[4]?.error).toContain('1行にまとめてください');
    expect(await ownedChildCount(ownerCells.id)).toBe(0);

    const imported = await importChildren(actor, rows);
    expect(imported.map((result) => result.status)).toEqual(['new', 'new', 'error', 'error', 'error']);
    const [haruto, yui] = imported;
    if (!haruto?.childId || !yui?.childId) throw new Error('お子さまを登録できませんでした。');

    const child = await testEnv.DB.prepare(`SELECT created_by AS createdBy, member_number AS memberNumber, honorific, gender,
      grade_code AS gradeCode, joined_month AS joinedMonth, drive_folder_id AS driveFolderId FROM children WHERE id = ?`)
      .bind(haruto.childId)
      .first();
    expect(child).toEqual({
      createdBy: ownerCells.id,
      memberNumber: 'CR12345',
      honorific: 'kun',
      gender: 'unspecified',
      gradeCode: 'e1',
      joinedMonth: '2025-04',
      // フォルダは取り込んだあとに drive-folders でまとめて作る。
      driveFolderId: null,
    });
    // 登録した管理者は担当に入らない。
    expect(await linksOf(haruto.childId)).toEqual([
      { coachId: ownerCells.id, role: 'owner' },
      ...[memberCells.id, loggedInMember.coachId].sort().map((coachId) => ({ coachId, role: 'member' })),
    ]);
    expect(await auditOf(haruto.childId)).toEqual([
      { action: 'add_member', actorCoachId: actor.admin.coachId, targetCoachId: expect.any(String) },
      { action: 'add_member', actorCoachId: actor.admin.coachId, targetCoachId: expect.any(String) },
      { action: 'create_child', actorCoachId: actor.admin.coachId, targetCoachId: ownerCells.id },
    ]);
    expect(await linksOf(yui.childId)).toEqual([{ coachId: ownerCells.id, role: 'owner' }]);

    // オーナーが初めてログインすると、取り込んだお子さまが一覧に出る。
    const owner = await createTestClient({ coachId: ownerCells.id, email: ownerCells.email.toLowerCase() });
    const list = childrenResponseSchema.parse(await (await request(owner, '/children')).json());
    expect(list.children.map((item) => item.name).sort()).toEqual(['はると', 'ゆい']);

    // 流し直しても作り直さない。CSV に足した担当だけを足す。
    const rerun = await importChildren(actor, [
      rows[0]!,
      { ...rows[1]!, memberEmails: memberCells.email },
    ]);
    expect(rerun).toEqual([
      { status: 'existing', childId: haruto.childId, memberNumber: 'CR12345', addedMembers: 0 },
      { status: 'existing', childId: yui.childId, memberNumber: 'CR12345', addedMembers: 1 },
    ]);
    expect(await ownedChildCount(ownerCells.id)).toBe(2);
    expect(await linksOf(yui.childId)).toEqual([
      { coachId: ownerCells.id, role: 'owner' },
      { coachId: memberCells.id, role: 'member' },
    ]);
  });

  it('同じ会員番号・お名前のお子さまが別のオーナーで登録済み・2名以上いるときは、登録せずに伝える', async () => {
    const actor = await adminActor();
    const registered = await createTestClient();
    await onboard(registered, 'わたなべ');
    const existing = await createChild(registered, 'みお', 'CR22222');
    const other = await createTestClient();
    await onboard(other, 'こばやし');

    const [mismatch] = await importChildren(actor, [childCells(other.email, { memberNumber: 'CR22222', name: 'みお' })]);
    expect(mismatch).toMatchObject({ status: 'error', childId: existing.id, error: expect.stringContaining('別のコーチをオーナーにして登録済み') });

    await createChild(registered, 'みお', 'CR22222');
    const [ambiguous] = await importChildren(actor, [childCells(registered.email, { memberNumber: 'CR22222', name: 'みお' })]);
    expect(ambiguous).toMatchObject({ status: 'error', error: expect.stringContaining('2名以上') });
    expect(await ownedChildCount(other.coachId)).toBe(0);
  });

  it('表示名の無いコーチ・いないコーチは担当にしない', async () => {
    const actor = await adminActor();
    const noName = await createTestClient();
    expect((await request(noName, '/me')).status).toBe(200);

    const [result] = await importChildren(actor, [childCells(noName.email, { memberEmails: 'nobody@example.com' })]);
    expect(result?.status).toBe('error');
    expect(result?.error).toContain('表示名が登録されていません');
    expect(result?.error).toContain('（nobody@example.com）のコーチがいません');
  });

  it(`担当が${MAX_ACTIVE_CHILDREN_PER_COACH}名のコーチは、dryRun でも本番でも行ごとに止める`, async () => {
    const actor = await adminActor();
    const full = newCoachCells('まんいん');
    const owner = newCoachCells('おーなー');
    await importCoaches([full, owner]);
    await fillUpToLimit(full.id);

    const rows = [
      childCells(full.email, { memberNumber: 'CR33333', name: 'あおい' }),
      childCells(owner.email, { memberNumber: 'CR33334', name: 'りく', memberEmails: full.email }),
    ];
    const planned = await importChildren(actor, rows, true);
    expect(planned.map((result) => result.status)).toEqual(['error', 'error']);
    expect(planned[0]?.error).toContain(`すでに${MAX_ACTIVE_CHILDREN_PER_COACH}名`);

    const imported = await importChildren(actor, rows);
    expect(imported[0]).toMatchObject({ status: 'error', error: expect.stringContaining(`オーナー（${full.email.toLowerCase()}）`) });
    expect(imported[0]?.childId).toBeUndefined();
    // オーナーだけで登録し、足せなかった担当を伝える（流し直すと、足りない担当だけを足す）。
    expect(imported[1]).toMatchObject({ status: 'error', childId: expect.any(String), addedMembers: 0, error: expect.stringContaining('お子さまは登録しましたが') });
    expect(await ownedChildCount(owner.id)).toBe(1);
  });
});
