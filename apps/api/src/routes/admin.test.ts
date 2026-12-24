import {
  ADMIN_CHILDREN_PAGE_SIZE,
  addDays,
  adminChildDetailResponseSchema,
  adminChildrenResponseSchema,
  adminCoachesResponseSchema,
  assessmentCreateResponseSchema,
  childDetailResponseSchema,
  childrenResponseSchema,
  generateShareCode,
  MAX_ACTIVE_CHILDREN_PER_COACH,
  meResponseSchema,
  reportResponseSchema,
  todayInJst,
} from '@papamo/shared';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  createChild,
  createCompletedAssessment,
  createTestClient,
  onboard,
  request,
  testEnv,
  type TestClient,
} from '../test-utils/api-client';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

async function adminDetail(admin: TestClient, childId: string) {
  const response = await request(admin, `/admin/children/${childId}`);
  expect(response.status).toBe(200);
  return adminChildDetailResponseSchema.parse(await response.json()).child;
}

async function postCoach(admin: TestClient, path: string, coachId: string) {
  return request(admin, path, { method: 'POST', body: JSON.stringify({ coachId }) });
}

async function adminList(admin: TestClient, params: Record<string, string>) {
  const response = await request(admin, `/admin/children?${new URLSearchParams(params).toString()}`);
  expect(response.status).toBe(200);
  return adminChildrenResponseSchema.parse(await response.json());
}

const namesOf = (list: { children: { name: string }[] }) => list.children.map((child) => child.name);

const shareCode = () => generateShareCode(crypto.getRandomValues(new Uint8Array(8)));

/** API で登録すると遅いので、お子さまと担当の行だけを直接入れる（ページ分け・上限の確認用）。 */
async function insertOwnedChildren(coachId: string, count: number, namePrefix: string) {
  const now = new Date().toISOString();
  await testEnv.DB.batch(Array.from({ length: count }, (_, index) => {
    const id = crypto.randomUUID();
    return [
      testEnv.DB.prepare(`INSERT INTO children (id, share_code, owner_share_code, created_by, name, honorific, gender,
        grade_code, grade_base_year, joined_month, ext_unlocked, archived_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'chan', 'unspecified', 'k2', 2026, '2026-01', 0, NULL, ?, ?)`)
        .bind(id, shareCode(), shareCode(), coachId, `${namePrefix}${String(index).padStart(3, '0')}`, now, now),
      testEnv.DB.prepare(`INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, 'owner', ?)`)
        .bind(id, coachId, now),
    ];
  }).flat());
}

describe('管理画面の API', () => {
  it('管理者でないコーチには /admin を403にし、/me で管理者かを返す', async () => {
    const coach = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(coach);
    await onboard(admin, '事務局');

    expect(meResponseSchema.parse(await (await request(coach, '/me')).json()).isAdmin).toBe(false);
    expect(meResponseSchema.parse(await (await request(admin, '/me')).json()).isAdmin).toBe(true);

    const child = await createChild(coach, 'ひなた');
    const forbidden = [
      await request(coach, '/admin/children'),
      await request(coach, '/admin/coaches'),
      await request(coach, `/admin/children/${child.id}`),
      await postCoach(coach, `/admin/children/${child.id}/members`, coach.coachId),
      await postCoach(coach, `/admin/children/${child.id}/owner`, coach.coachId),
      await request(coach, `/admin/children/${child.id}/members/${coach.coachId}`, { method: 'DELETE' }),
    ];
    for (const response of forbidden) {
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'forbidden' } });
    }
  });

  it('管理者は担当していないお子さま（アーカイブ中を含む）と共有コードを見られる', async () => {
    const owner = await createTestClient();
    const member = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner, 'おーなー');
    await onboard(member, 'めんばー');
    await onboard(admin, '事務局');
    const active = await createChild(owner, 'そら');
    const archived = await createChild(owner, 'うみ');
    const completed = await createCompletedAssessment(owner, active.id);
    await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: active.shareCode }) });
    expect((await request(owner, `/children/${archived.id}/archive`, { method: 'POST' })).status).toBe(200);

    const list = await adminList(admin, { coach: owner.coachId, scope: 'all' });
    const listedActive = list.children.find((child) => child.id === active.id);
    expect(listedActive).toMatchObject({
      name: 'そら',
      archivedAt: null,
      coaches: [
        { coachId: owner.coachId, role: 'owner' },
        { coachId: member.coachId, role: 'member' },
      ],
      latestCompleted: { id: completed.id, seqNo: 1, coachId: owner.coachId },
      draft: null,
      state: { key: 'ok' },
    });
    expect(list.children.find((child) => child.id === archived.id)).toMatchObject({ state: null, latestCompleted: null });
    // アーカイブ中は一覧の最後に並べる。
    expect(list.children.findIndex((child) => child.id === archived.id))
      .toBeGreaterThan(list.children.findIndex((child) => child.id === active.id));
    expect(list.coaches.find((coach) => coach.id === owner.coachId)).toMatchObject({ displayName: 'おーなー' });
    expect(list).toMatchObject({ total: 2, page: 1, counts: { active: 1, archived: 1 } });

    const detailResponse = adminChildDetailResponseSchema.parse(await (await request(admin, `/admin/children/${active.id}`)).json());
    // 詳細に載せるコーチは、そのお子さまに関わった人だけ（全コーチは /admin/coaches から読む）。
    expect(detailResponse.coaches.map((coach) => coach.id).sort()).toEqual([owner.coachId, member.coachId].sort());
    const detail = detailResponse.child;
    expect(detail).toMatchObject({
      shareCode: active.shareCode,
      ownerShareCode: active.ownerShareCode,
      createdBy: owner.coachId,
      assessments: [{ id: completed.id, seqNo: 1, status: 'done', reportAvailable: true, hasUnreportedChanges: false }],
      auditLogs: [],
    });

    // 管理者として見ても、自分の担当一覧には出ない。
    expect(childrenResponseSchema.parse(await (await request(admin, '/children')).json()).children).toEqual([]);
    expect((await request(admin, '/admin/children/missing')).status).toBe(404);
  });

  it('管理者は担当外のレポートを読めるが、入力の取得・編集・レポートの更新はできない', async () => {
    const owner = await createTestClient();
    const admin = await createTestClient({
      admin: true,
      renderPdf: async () => [new TextEncoder().encode('%PDF-admin') as Uint8Array<ArrayBuffer>],
    });
    await onboard(owner);
    await onboard(admin, '事務局');
    const child = await createChild(owner, 'かい');
    const completed = await createCompletedAssessment(owner, child.id);

    const reportResponse = await request(admin, `/assessments/${completed.id}/report`);
    expect(reportResponse.status).toBe(200);
    expect(reportResponseSchema.parse(await reportResponse.json())).toMatchObject({
      childId: child.id,
      access: 'admin',
      readOnly: true,
    });
    const ownerReport = reportResponseSchema.parse(await (await request(owner, `/assessments/${completed.id}/report`)).json());
    expect(ownerReport).toMatchObject({ access: 'member', readOnly: false });

    const pdfResponse = await request(admin, `/assessments/${completed.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html: '<main>レポート</main>' }),
    });
    expect(pdfResponse.status).toBe(200);

    expect((await request(admin, `/children/${child.id}`)).status).toBe(403);
    expect((await request(admin, `/assessments/${completed.id}`)).status).toBe(403);
    expect((await request(admin, `/assessments/${completed.id}/complete`, { method: 'POST' })).status).toBe(403);
    expect((await request(admin, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    })).status).toBe(403);
  });

  it('担当の追加・オーナー移譲・解除をして、操作を記録する', async () => {
    const owner = await createTestClient();
    const successor = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner);
    await onboard(successor);
    await onboard(admin, '事務局');
    const child = await createChild(owner, 'れん');

    // 管理者が自分を担当に追加すると、通常の画面で入力できる。
    const addSelf = await postCoach(admin, `/admin/children/${child.id}/members`, admin.coachId);
    expect(addSelf.status).toBe(200);
    expect(childDetailResponseSchema.parse(await (await request(admin, `/children/${child.id}`)).json()).child.role).toBe('member');
    const draftResponse = await request(admin, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    expect(draftResponse.status).toBe(201);
    assessmentCreateResponseSchema.parse(await draftResponse.json());

    expect((await postCoach(admin, `/admin/children/${child.id}/members`, admin.coachId)).status).toBe(409);

    const transfer = await postCoach(admin, `/admin/children/${child.id}/owner`, successor.coachId);
    expect(transfer.status).toBe(200);
    const transferred = adminChildDetailResponseSchema.parse(await transfer.json()).child;
    expect(transferred.coaches).toEqual(expect.arrayContaining([
      expect.objectContaining({ coachId: successor.coachId, role: 'owner' }),
      expect.objectContaining({ coachId: owner.coachId, role: 'member' }),
    ]));
    expect(transferred.coaches[0]).toMatchObject({ coachId: successor.coachId, role: 'owner' });
    // 前のオーナーが控えていたコードで取り戻せないよう、オーナーを移すコードは作り直す。
    expect(transferred.ownerShareCode).not.toBe(child.ownerShareCode);
    expect(transferred.shareCode).toBe(child.shareCode);
    expect(childDetailResponseSchema.parse(await (await request(successor, `/children/${child.id}`)).json()).child.role).toBe('owner');
    expect((await postCoach(admin, `/admin/children/${child.id}/owner`, successor.coachId)).status).toBe(409);

    const removeOwner = await request(admin, `/admin/children/${child.id}/members/${successor.coachId}`, { method: 'DELETE' });
    expect(removeOwner.status).toBe(409);
    const removeFormerOwner = await request(admin, `/admin/children/${child.id}/members/${owner.coachId}`, { method: 'DELETE' });
    expect(removeFormerOwner.status).toBe(200);
    expect((await request(owner, `/children/${child.id}`)).status).toBe(403);
    expect((await request(admin, `/admin/children/${child.id}/members/${owner.coachId}`, { method: 'DELETE' })).status).toBe(404);

    const detail = await adminDetail(admin, child.id);
    expect(detail.auditLogs.map((log) => [log.action, log.actorCoachId, log.targetCoachId, log.previousOwnerId])).toEqual([
      ['remove_member', admin.coachId, owner.coachId, null],
      ['transfer_owner', admin.coachId, successor.coachId, owner.coachId],
      ['add_member', admin.coachId, admin.coachId, null],
    ]);
  });

  it('表示名を登録していないコーチは担当にできず、アーカイブ中のお子さまは移せる', async () => {
    const owner = await createTestClient();
    const notOnboarded = await createTestClient();
    const successor = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner);
    await onboard(successor);
    await onboard(admin, '事務局');
    await request(notOnboarded, '/me');
    const child = await createChild(owner, 'あおい');
    expect((await request(owner, `/children/${child.id}/archive`, { method: 'POST' })).status).toBe(200);

    expect((await postCoach(admin, `/admin/children/${child.id}/members`, notOnboarded.coachId)).status).toBe(404);
    expect((await postCoach(admin, `/admin/children/${child.id}/members`, 'missing')).status).toBe(404);
    expect((await request(admin, `/admin/children/${child.id}/members`, { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await postCoach(admin, '/admin/children/missing/owner', successor.coachId)).status).toBe(404);

    // 共有コードではアーカイブ中のお子さまを取り込めないが、管理者なら引き継げる。
    expect((await postCoach(admin, `/admin/children/${child.id}/owner`, successor.coachId)).status).toBe(200);
    const archived = childrenResponseSchema.parse(await (await request(successor, '/children?archived=1')).json()).children;
    expect(archived).toEqual([expect.objectContaining({ id: child.id, role: 'owner' })]);
  });

  it('状態・在籍の人数を数え、状態で絞り込み、対応が必要な順に並べる', async () => {
    const owner = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner, 'じょうたい');
    await onboard(admin, '事務局');
    const first = await createChild(owner, 'はじめ');
    const drafting = await createChild(owner, 'にゅうりょく');
    const due = await createChild(owner, 'ちかい');
    const ok = await createChild(owner, 'よてい');
    const archived = await createChild(owner, 'たいかい');
    await request(owner, `/children/${drafting.id}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) });
    const dueAssessment = await createCompletedAssessment(owner, due.id);
    await createCompletedAssessment(owner, ok.id);
    await request(owner, `/children/${archived.id}/archive`, { method: 'POST' });
    // 前回から100日たった回（レポートに反映した実施日で判定する）。
    const longAgo = addDays(todayInJst(), -100);
    await testEnv.DB.batch([
      testEnv.DB.prepare('UPDATE assessments SET assessed_on = ? WHERE id = ?').bind(longAgo, dueAssessment.id),
      testEnv.DB.prepare(`UPDATE reports SET assessment_input = json_set(assessment_input, '$.assessedOn', ?) WHERE assessment_id = ?`)
        .bind(longAgo, dueAssessment.id),
    ]);
    // 次の回を入力中でも、完了するまでは前の回で判定する。
    const dueDraft = await request(owner, `/children/${due.id}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) });
    expect(dueDraft.status).toBe(201);

    // 入力中は状態にせず、完了した回で 初回未実施／次回が近い・過ぎている／予定どおり に分ける。
    const all = await adminList(admin, { coach: owner.coachId, scope: 'all' });
    expect(namesOf(all)).toEqual(['ちかい', 'にゅうりょく', 'はじめ', 'よてい', 'たいかい']);
    expect(all.children.map((child) => child.state?.key ?? null)).toEqual(['due', 'first', 'first', 'ok', null]);
    expect(all.children.map((child) => child.draft?.seqNo ?? null)).toEqual([2, 1, null, null, null]);
    expect(all.counts).toEqual({ active: 4, archived: 1, states: { first: 2, due: 1, ok: 1 } });

    expect(namesOf(await adminList(admin, { coach: owner.coachId, state: 'due' }))).toEqual(['ちかい']);
    expect(namesOf(await adminList(admin, { coach: owner.coachId, state: 'first' }))).toEqual(['にゅうりょく', 'はじめ']);
    expect(namesOf(await adminList(admin, { coach: owner.coachId, scope: 'archived' }))).toEqual(['たいかい']);
    // アーカイブ中には状態が無いので、状態で絞るとアーカイブだけの一覧は空になる。
    expect(await adminList(admin, { coach: owner.coachId, scope: 'archived', state: 'first' })).toMatchObject({ total: 0, children: [] });
    expect(namesOf(await adminList(admin, { coach: owner.coachId, sort: 'name' })))
      .toEqual(['ちかい', 'にゅうりょく', 'はじめ', 'よてい']);
    expect(namesOf(await adminList(admin, { coach: owner.coachId, sort: 'created' })))
      .toEqual(['よてい', 'ちかい', 'にゅうりょく', 'はじめ']);
    expect(first.id).toBeTruthy();
    // 手で書き換えた URL でも、不正な値（廃止した「入力中」を含む）は既定に戻して返す。
    expect(namesOf(await adminList(admin, { coach: owner.coachId, scope: 'x', state: 'draft', sort: 'z', page: '-1' })))
      .toEqual(['ちかい', 'にゅうりょく', 'はじめ', 'よてい']);
  });

  it('お名前・会員番号・共有コード・担当コーチの名前とメールで探し、コーチの役割でも絞り込める', async () => {
    const owner = await createTestClient();
    const member = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner, 'けんさく');
    await onboard(member, 'みつける');
    await onboard(admin, '事務局');
    const target = await createChild(owner, 'さがしもの', 'CR11112');
    const other = await createChild(owner, 'べつのこ', 'CR33334');
    // 兄弟で会員番号が同じことがある。
    await createChild(owner, 'きょうだい', 'CR11112');
    await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: target.shareCode }) });
    const mine = { coach: owner.coachId };

    expect(namesOf(await adminList(admin, { ...mine, q: 'がしも' }))).toEqual(['さがしもの']);
    // 会員番号は一部一致で、大文字・小文字と全角・半角を問わない。同じ番号の兄弟はどちらも出す。
    expect(namesOf(await adminList(admin, { ...mine, q: 'cr1111', sort: 'name' }))).toEqual(['きょうだい', 'さがしもの']);
    expect(namesOf(await adminList(admin, { ...mine, q: '３３３' }))).toEqual(['べつのこ']);
    // 内部のIDでは探さない。
    expect((await adminList(admin, { ...mine, q: target.id })).total).toBe(0);
    // 共有コードは「-」と大文字・小文字を問わず、4文字から探す。
    expect(namesOf(await adminList(admin, { ...mine, q: target.shareCode.slice(0, 6).toLowerCase() }))).toEqual(['さがしもの']);
    expect(namesOf(await adminList(admin, { ...mine, q: target.ownerShareCode!.replace('-', '') }))).toEqual(['さがしもの']);
    expect(namesOf(await adminList(admin, { ...mine, q: 'みつけるコーチ' }))).toEqual(['さがしもの']);
    expect(namesOf(await adminList(admin, { ...mine, q: member.email.slice(0, 12).toUpperCase() }))).toEqual(['さがしもの']);
    // % や _ は文字として探す（すべてに当たらない）。
    expect((await adminList(admin, { ...mine, q: '%' })).total).toBe(0);
    expect((await adminList(admin, { ...mine, q: '_' })).total).toBe(0);
    expect(other.id).toBeTruthy();

    expect(namesOf(await adminList(admin, { coach: member.coachId }))).toEqual(['さがしもの']);
    expect(namesOf(await adminList(admin, { coach: member.coachId, role: 'owner' }))).toEqual([]);
    expect(namesOf(await adminList(admin, { coach: owner.coachId, role: 'owner', sort: 'name' }))).toEqual(['きょうだい', 'さがしもの', 'べつのこ']);
  });

  it(`一覧を${ADMIN_CHILDREN_PAGE_SIZE}名ずつのページに分け、範囲外のページは最後のページに寄せる`, async () => {
    const owner = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner, 'たくさん');
    await onboard(admin, '事務局');
    const extra = 7;
    await insertOwnedChildren(owner.coachId, ADMIN_CHILDREN_PAGE_SIZE + extra, 'ぺーじ');

    const firstPage = await adminList(admin, { coach: owner.coachId, sort: 'name' });
    expect(firstPage).toMatchObject({ page: 1, pageSize: ADMIN_CHILDREN_PAGE_SIZE, total: ADMIN_CHILDREN_PAGE_SIZE + extra });
    expect(firstPage.children).toHaveLength(ADMIN_CHILDREN_PAGE_SIZE);
    expect(firstPage.children[0]!.name).toBe('ぺーじ000');
    expect(firstPage.coaches.map((coach) => coach.id)).toEqual([owner.coachId]);

    const secondPage = await adminList(admin, { coach: owner.coachId, sort: 'name', page: '2' });
    expect(namesOf(secondPage)).toEqual(Array.from({ length: extra }, (_, index) => `ぺーじ${String(ADMIN_CHILDREN_PAGE_SIZE + index).padStart(3, '0')}`));
    expect((await adminList(admin, { coach: owner.coachId, sort: 'name', page: '99' })).page).toBe(2);
  });

  it('コーチの一覧に、担当とオーナーの人数（アーカイブ中を除く）と最終利用を載せる', async () => {
    const owner = await createTestClient();
    const member = await createTestClient();
    const idle = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner, 'にんずう');
    await onboard(member, 'めんばー');
    await request(idle, '/me');
    await onboard(admin, '事務局');
    const shared = await createChild(owner, 'いっしょ');
    await createChild(owner, 'ひとり');
    const archived = await createChild(owner, 'おやすみ');
    await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: shared.shareCode }) });
    await request(owner, `/children/${archived.id}/archive`, { method: 'POST' });

    const response = await request(admin, '/admin/coaches');
    expect(response.status).toBe(200);
    const { coaches } = adminCoachesResponseSchema.parse(await response.json());
    expect(coaches.find((coach) => coach.id === owner.coachId)).toMatchObject({ displayName: 'にんずう', activeChildren: 2, ownedChildren: 2 });
    expect(coaches.find((coach) => coach.id === member.coachId)).toMatchObject({ activeChildren: 1, ownedChildren: 0 });
    expect(coaches.find((coach) => coach.id === idle.coachId)).toMatchObject({ displayName: null, activeChildren: 0, ownedChildren: 0 });
  });

  it(`担当が${MAX_ACTIVE_CHILDREN_PER_COACH}名に達したコーチには、担当を増やす操作を409で止める`, async () => {
    const owner = await createTestClient();
    const full = await createTestClient();
    const admin = await createTestClient({ admin: true });
    await onboard(owner);
    await onboard(full);
    await onboard(admin, '事務局');
    const child = await createChild(owner, 'ゆう');

    await insertOwnedChildren(full.coachId, MAX_ACTIVE_CHILDREN_PER_COACH, '上限');

    const addResponse = await postCoach(admin, `/admin/children/${child.id}/members`, full.coachId);
    expect(addResponse.status).toBe(409);
    await expect(addResponse.json()).resolves.toMatchObject({
      error: { code: 'conflict', message: expect.stringContaining(`${MAX_ACTIVE_CHILDREN_PER_COACH}名まで`) },
    });
    expect((await postCoach(admin, `/admin/children/${child.id}/owner`, full.coachId)).status).toBe(409);
    expect((await adminDetail(admin, child.id)).auditLogs).toEqual([]);
  });

  describe('管理者による登録情報の修正（PATCH /admin/children/:id）', () => {
    const patch = (client: TestClient, childId: string, body: unknown) =>
      request(client, `/admin/children/${childId}`, { method: 'PATCH', body: JSON.stringify(body) });

    async function setup() {
      const owner = await createTestClient();
      const admin = await createTestClient({ admin: true });
      await onboard(owner);
      await onboard(admin, '事務局');
      return { owner, admin, child: await createChild(owner, 'こはる') };
    }

    it('担当していなくても全項目を直せ、担当コーチの画面にも反映し、記録を残す', async () => {
      const { owner, admin, child } = await setup();
      const response = await patch(admin, child.id, {
        name: 'こはく', memberNumber: 'CR76543', honorific: 'san', gender: 'girl', gradeCode: 'j1', joinedMonth: '2025-05',
      });
      expect(response.status).toBe(200);
      const expected = { name: 'こはく', memberNumber: 'CR76543', honorific: 'san', gender: 'girl', joinedMonth: '2025-05', grade: { code: 'j1' } };
      const updated = adminChildDetailResponseSchema.parse(await response.json()).child;
      expect(updated).toMatchObject(expected);
      expect(updated.coaches).toEqual([expect.objectContaining({ coachId: owner.coachId, role: 'owner' })]);
      expect(updated.auditLogs.map((log) => [log.action, log.actorCoachId, log.targetCoachId])).toEqual([['update_child', admin.coachId, owner.coachId]]);
      expect(childDetailResponseSchema.parse(await (await request(owner, `/children/${child.id}`)).json()).child).toMatchObject(expected);

      // 何も変えない保存では記録を増やさない。
      expect((await patch(admin, child.id, { name: 'こはく', memberNumber: 'CR76543' })).status).toBe(200);
      expect((await adminDetail(admin, child.id)).auditLogs).toHaveLength(1);

      // 高校卒業以上も担当コーチの編集と同じく選べる。
      const graduated = await patch(admin, child.id, { gradeCode: 'graduated' });
      expect(adminChildDetailResponseSchema.parse(await graduated.json()).child.grade.code).toBe('graduated');
    });

    it('不正な値は400、アーカイブ中は409、管理者でなければ403、存在しなければ404', async () => {
      const { owner, admin, child } = await setup();
      expect((await patch(admin, child.id, { memberNumber: 'ABC' })).status).toBe(400);
      expect((await patch(owner, child.id, { name: 'べつ' })).status).toBe(403);
      expect((await patch(admin, 'missing', { name: 'べつ' })).status).toBe(404);
      expect((await request(admin, `/admin/children/${child.id}/archive`, { method: 'POST' })).status).toBe(200);
      expect((await patch(admin, child.id, { name: 'べつ' })).status).toBe(409);
      expect((await adminDetail(admin, child.id)).name).toBe('こはる');
    });
  });

  describe('管理者によるアーカイブ・復元・削除', () => {
    const act = (client: TestClient, childId: string, action: 'archive' | 'unarchive') =>
      request(client, `/admin/children/${childId}/${action}`, { method: 'POST' });
    const remove = (client: TestClient, childId: string) => request(client, `/admin/children/${childId}`, { method: 'DELETE' });

    async function setup() {
      const owner = await createTestClient();
      const admin = await createTestClient({ admin: true });
      await onboard(owner);
      await onboard(admin, '事務局');
      return { owner, admin };
    }

    it('担当していなくてもアーカイブ・復元でき、担当は変えずに記録を残す', async () => {
      const { owner, admin } = await setup();
      const child = await createChild(owner, 'つむぎ');

      const archived = await act(admin, child.id, 'archive');
      expect(archived.status).toBe(200);
      expect(adminChildDetailResponseSchema.parse(await archived.json()).child.archivedAt).not.toBeNull();
      expect(childrenResponseSchema.parse(await (await request(owner, '/children')).json()).children).toEqual([]);
      expect((await act(admin, child.id, 'archive')).status).toBe(409);

      expect((await act(admin, child.id, 'unarchive')).status).toBe(200);
      expect((await act(admin, child.id, 'unarchive')).status).toBe(409);
      expect(childrenResponseSchema.parse(await (await request(owner, '/children')).json()).children.map((item) => item.id)).toEqual([child.id]);

      const detail = await adminDetail(admin, child.id);
      expect(detail.archivedAt).toBeNull();
      expect(detail.coaches).toEqual([expect.objectContaining({ coachId: owner.coachId, role: 'owner' })]);
      expect(detail.auditLogs.map((log) => [log.action, log.actorCoachId, log.targetCoachId])).toEqual([
        ['unarchive_child', admin.coachId, owner.coachId],
        ['archive_child', admin.coachId, owner.coachId],
      ]);
    });

    it('オーナーの担当が上限に達していたら復元を409で止める', async () => {
      const { owner, admin } = await setup();
      const child = await createChild(owner, 'いつき');
      expect((await act(admin, child.id, 'archive')).status).toBe(200);
      await insertOwnedChildren(owner.coachId, MAX_ACTIVE_CHILDREN_PER_COACH, '復元上限');

      const response = await act(admin, child.id, 'unarchive');
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ error: { message: expect.stringContaining('オーナーのコーチ') } });
      expect((await adminDetail(admin, child.id)).archivedAt).not.toBeNull();
    });

    it('最初のレポートの前なら、記録の残るお子さまも入力中の回と担当ごと削除し、ほかのお子さまは残す', async () => {
      const { owner, admin } = await setup();
      const child = await createChild(owner, 'かなで');
      const kept = await createChild(owner, 'かなで');
      expect((await request(owner, `/children/${child.id}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) })).status).toBe(201);
      expect((await act(admin, child.id, 'archive')).status).toBe(200);

      expect((await remove(admin, child.id)).status).toBe(204);
      expect((await request(admin, `/admin/children/${child.id}`)).status).toBe(404);
      expect((await remove(admin, child.id)).status).toBe(404);
      expect(childrenResponseSchema.parse(await (await request(owner, '/children')).json()).children.map((item) => item.id)).toEqual([kept.id]);
    });

    it('レポートのあるお子さまは409で削除できない', async () => {
      const { owner, admin } = await setup();
      const child = await createChild(owner, 'みなと');
      await createCompletedAssessment(owner, child.id);

      expect((await remove(admin, child.id)).status).toBe(409);
      expect((await adminDetail(admin, child.id)).assessments).toHaveLength(1);
    });

    it('管理者でなければ、オーナーでも403', async () => {
      const { owner } = await setup();
      const child = await createChild(owner, 'ひなた');
      expect((await act(owner, child.id, 'archive')).status).toBe(403);
      expect((await act(owner, child.id, 'unarchive')).status).toBe(403);
      expect((await remove(owner, child.id)).status).toBe(403);
      expect((await request(owner, `/children/${child.id}`)).status).toBe(200);
    });

    it('存在しないお子さまは404', async () => {
      const { admin } = await setup();
      expect((await act(admin, 'missing', 'archive')).status).toBe(404);
      expect((await remove(admin, 'missing')).status).toBe(404);
    });
  });

  describe('管理者が、ほかのコーチをオーナーにして登録する（POST /admin/children）', () => {
    const registration = { name: 'みらい', honorific: 'chan', gradeCode: 'k2', joinedMonth: '2026-12', memberNumber: 'CR22222' };
    const register = (client: TestClient, extra: Record<string, unknown>) =>
      request(client, '/admin/children', { method: 'POST', body: JSON.stringify({ ...registration, ...extra }) });

    it('指定したコーチがオーナーになり、管理者は担当に入らず、操作が記録に残る', async () => {
      const coach = await createTestClient();
      const admin = await createTestClient({ admin: true });
      await onboard(coach, 'さとう');
      await onboard(admin, '事務局');

      const response = await register(admin, { ownerCoachId: coach.coachId });
      expect(response.status).toBe(201);
      const { child } = adminChildDetailResponseSchema.parse(await response.json());

      expect(child).toMatchObject({ name: 'みらい', memberNumber: 'CR22222', createdBy: coach.coachId });
      expect(childrenResponseSchema.parse(await (await request(coach, '/children')).json()).children.map((item) => item.id)).toEqual([child.id]);
      expect(childrenResponseSchema.parse(await (await request(admin, '/children')).json()).children).toEqual([]);
      const detail = await adminDetail(admin, child.id);
      expect(detail.coaches).toEqual([expect.objectContaining({ coachId: coach.coachId, role: 'owner' })]);
      expect(detail.auditLogs.map((log) => [log.action, log.actorCoachId, log.targetCoachId, log.previousOwnerId])).toEqual([
        ['create_child', admin.coachId, coach.coachId, null],
      ]);
    });

    it('管理者が自分をオーナーに選んでもよい（担当に入り、記録は残る）', async () => {
      const admin = await createTestClient({ admin: true });
      await onboard(admin, '事務局');

      const { child } = adminChildDetailResponseSchema.parse(
        await (await register(admin, { ownerCoachId: admin.coachId, memberNumber: 'CR22223' })).json(),
      );

      expect(childrenResponseSchema.parse(await (await request(admin, '/children')).json()).children.map((item) => item.id)).toEqual([child.id]);
      expect((await adminDetail(admin, child.id)).auditLogs.map((log) => log.action)).toEqual(['create_child']);
    });

    it('管理者でないコーチは403で、お子さまは作られない', async () => {
      const coach = await createTestClient();
      const other = await createTestClient();
      await onboard(coach);
      await onboard(other);

      const response = await register(coach, { ownerCoachId: other.coachId });
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'forbidden' } });
      expect(childrenResponseSchema.parse(await (await request(other, '/children')).json()).children).toEqual([]);
      expect(childrenResponseSchema.parse(await (await request(coach, '/children')).json()).children).toEqual([]);
    });

    it('オーナーを選ばないと400で、お子さまは作られない', async () => {
      const admin = await createTestClient({ admin: true });
      await onboard(admin, '事務局');

      const response = await register(admin, { memberNumber: 'CR22224' });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'validation' } });
      expect((await adminList(admin, { scope: 'all', q: 'CR22224' })).children).toEqual([]);
    });

    it('表示名を登録していないコーチ・存在しないコーチは404で、お子さまは作られない', async () => {
      const notOnboarded = await createTestClient();
      const admin = await createTestClient({ admin: true });
      await onboard(admin, '事務局');
      await request(notOnboarded, '/me');

      for (const ownerCoachId of [notOnboarded.coachId, 'no-such-coach']) {
        const response = await register(admin, { ownerCoachId, memberNumber: 'CR33333' });
        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'not_found' } });
      }
      expect((await adminList(admin, { scope: 'all', q: 'CR33333' })).children).toEqual([]);
    });

    it(`担当が${MAX_ACTIVE_CHILDREN_PER_COACH}名に達したコーチはオーナーにできず、409で止める`, async () => {
      const full = await createTestClient();
      const admin = await createTestClient({ admin: true });
      await onboard(full);
      await onboard(admin, '事務局');
      await insertOwnedChildren(full.coachId, MAX_ACTIVE_CHILDREN_PER_COACH, '上限');

      const response = await register(admin, { ownerCoachId: full.coachId, memberNumber: 'CR44444' });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'conflict', message: expect.stringContaining('そのコーチ') },
      });
      expect((await adminList(admin, { scope: 'all', q: 'CR44444' })).children).toEqual([]);
    });
  });
});
