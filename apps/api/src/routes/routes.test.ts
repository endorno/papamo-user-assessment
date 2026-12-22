import {
  assessmentCreateResponseSchema,
  assessmentResponseSchema,
  childDetailResponseSchema,
  childImportResponseSchema,
  childResponseSchema,
  childrenResponseSchema,
  generateShareCode,
  MAX_ACTIVE_CHILDREN_PER_COACH,
  meResponseSchema,
  REPORT_PDF_HTML_MAX_LENGTH,
  reportResponseSchema,
  schoolYear,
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
} from '../test-utils/api-client';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

describe('API ルート結合', () => {
  it('初回ログイン時は自分の情報以外を403にし、表示名登録後に進める', async () => {
    const client = await createTestClient();
    const meResponse = await request(client, '/me');
    expect(meResponse.status).toBe(200);
    expect(await meResponse.json()).toMatchObject({ displayName: null });

    const blockedResponse = await request(client, '/children');
    expect(blockedResponse.status).toBe(403);
    await expect(blockedResponse.json()).resolves.toEqual({
      error: { code: 'onboarding_required', message: '最初に表示名を登録してください。' },
    });

    await onboard(client);
    const childrenResponse = await request(client, '/children');
    expect(childrenResponse.status).toBe(200);
    expect(childrenResponseSchema.parse(await childrenResponse.json()).children).toEqual([]);
  });

  it('同じメールアドレスのコーチが別の ID ですでにいれば、ログインを止めて2つ目の行を作らない', async () => {
    const coachesWithEmail = async (email: string) => (await testEnv.DB
      .prepare('SELECT id, email FROM coaches WHERE lower(email) = ?')
      .bind(email.toLowerCase())
      .all<{ id: string; email: string }>()).results;

    // メニュー構築サイトでアカウントを作り直した（メールアドレスは同じで ID だけが違う）。大文字・小文字も問わない。
    const original = await createTestClient();
    await onboard(original);
    const recreated = await createTestClient({ email: original.email.toUpperCase() });
    const blocked = await request(recreated, '/me');
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ error: { code: 'conflict', message: expect.stringContaining('別のアカウント') } });
    expect(await coachesWithEmail(original.email)).toEqual([{ id: original.coachId, email: original.email }]);
    expect((await request(original, '/children')).status).toBe(200);

    // ログイン中のコーチのメールアドレスが、ほかのコーチと同じものに変わったときも止め、元のメールアドレスのまま残す。
    const other = await createTestClient();
    expect((await request(other, '/me')).status).toBe(200);
    const renamed = await createTestClient({ coachId: original.coachId, email: other.email });
    expect((await request(renamed, '/me')).status).toBe(409);
    expect(await coachesWithEmail(original.email)).toEqual([{ id: original.coachId, email: original.email }]);
  });

  it('表示名は名前の後ろに入力された「コーチ」を落として保存する', async () => {
    const client = await createTestClient();
    const response = await request(client, '/me', {
      method: 'PUT',
      body: JSON.stringify({ displayName: 'さとうコーチ' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ displayName: 'さとう' });

    const titleOnly = await request(client, '/me', {
      method: 'PUT',
      body: JSON.stringify({ displayName: 'コーチ' }),
    });
    expect(titleOnly.status).toBe(400);
  });

  it('作成・自動保存・完了・レポート取得を共有レスポンススキーマで検証する', async () => {
    const client = await createTestClient();
    await onboard(client);
    const child = await createChild(client, 'ゆい');

    const ownerRemoval = await request(client, `/children/${child.id}/membership`, { method: 'DELETE' });
    expect(ownerRemoval.status).toBe(403);

    const createResponse = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    expect(createResponse.status).toBe(201);
    const created = assessmentCreateResponseSchema.parse(await createResponse.json()).assessment;

    const duplicateResponse = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    expect(duplicateResponse.status).toBe(409);

    const detailResponse = await request(client, `/assessments/${created.id}`);
    const detail = assessmentResponseSchema.parse(await detailResponse.json()).assessment;
    const incompleteResponse = await request(client, `/assessments/${created.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: detail.updatedAt }),
    });
    expect(incompleteResponse.status).toBe(400);

    const patchResponse = await request(client, `/assessments/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          lv: { post: 3, eyeh: 4, hand: 5 },
          observations: {},
          troubles: ['よく物にぶつかる・つまずく'],
        },
        updatedAt: detail.updatedAt,
      }),
    });
    expect(patchResponse.status).toBe(200);
    const saved = assessmentResponseSchema.parse(await patchResponse.json()).assessment;

    const completeResponse = await request(client, `/assessments/${created.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: saved.updatedAt }),
    });
    expect(completeResponse.status).toBe(200);
    expect(reportResponseSchema.parse(await completeResponse.json()).report.kind).toBe('first');

    const reportResponse = await request(client, `/assessments/${created.id}/report`);
    expect(reportResponse.status).toBe(200);
    const firstReport = reportResponseSchema.parse(await reportResponse.json());
    expect(firstReport.report.header.childName).toBe('ゆい');
    // 次の回ができるまでは、レポート画面から入力を直しに戻れる。
    expect(firstReport.readOnly).toBe(false);

    const completedDetailResponse = await request(client, `/assessments/${created.id}`);
    const completedDetail = assessmentResponseSchema.parse(await completedDetailResponse.json()).assessment;
    const completedPatchResponse = await request(client, `/assessments/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        data: {
          ...completedDetail.data,
          lv: { ...completedDetail.data.lv, post: 10 },
        },
        updatedAt: completedDetail.updatedAt,
      }),
    });
    expect(completedPatchResponse.status).toBe(200);
    const editedDetail = assessmentResponseSchema.parse(await completedPatchResponse.json()).assessment;
    // 自動保存ではレポートを作り直さず、未反映の変更として知らせる。
    const unchangedReportResponse = await request(client, `/assessments/${created.id}/report`);
    const unchangedReport = reportResponseSchema.parse(await unchangedReportResponse.json());
    expect(unchangedReport.report.levels.find(({ key }) => key === 'post')?.lv).toBe(3);
    expect(unchangedReport.hasUnreportedChanges).toBe(true);

    const nextWhilePending = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    expect(nextWhilePending.status).toBe(409);

    const updateResponse = await request(client, `/assessments/${created.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: editedDetail.updatedAt }),
    });
    expect(updateResponse.status).toBe(200);
    const updatedReport = reportResponseSchema.parse(await updateResponse.json());
    expect(updatedReport.report.levels.find(({ key }) => key === 'post')?.lv).toBe(10);
    expect(updatedReport.hasUnreportedChanges).toBe(false);

    const revertDetail = assessmentResponseSchema.parse(await (await request(client, `/assessments/${created.id}`)).json()).assessment;
    const secondEdit = await request(client, `/assessments/${created.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: { ...revertDetail.data, observationNotes: { post: '戻す前の所見' } }, updatedAt: revertDetail.updatedAt }),
    });
    const secondEdited = assessmentResponseSchema.parse(await secondEdit.json()).assessment;
    const revertResponse = await request(client, `/assessments/${created.id}/revert`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: secondEdited.updatedAt }),
    });
    expect(revertResponse.status).toBe(200);
    expect(assessmentResponseSchema.parse(await revertResponse.json()).assessment.data.observationNotes).toEqual({});

    const nextAssessment = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    expect(nextAssessment.status).toBe(201);
    const lockedReport = reportResponseSchema.parse(await (await request(client, `/assessments/${created.id}/report`)).json());
    expect(lockedReport.readOnly).toBe(true);

    const doneDeletion = await request(client, `/assessments/${created.id}`, { method: 'DELETE' });
    expect(doneDeletion.status).toBe(409);
    const childDeletion = await request(client, `/children/${child.id}`, { method: 'DELETE' });
    expect(childDeletion.status).toBe(409);
  });

  it('保存済みのレポートは、外した「アルゴリズム調整中」のキーや力の名前の欠けがあっても作成時の内容のまま返す', async () => {
    const client = await createTestClient();
    await onboard(client);
    const child = await createChild(client, 'ゆい');
    const assessment = await createCompletedAssessment(client, child.id);

    // 作成後に TUNING_NOTES からキーを外し、力の名前（clinicalName）の保存を足した状況を、保存側を書き換えて再現する。
    const row = await testEnv.DB.prepare('SELECT content FROM reports WHERE assessment_id = ?').bind(assessment.id).first<{ content: string }>();
    const stored = JSON.parse(row!.content);
    stored.tuning = [{ key: 'retiredKey', label: '決まった項目', note: '決まった' }];
    stored.levels = stored.levels.map(({ clinicalName: _clinicalName, ...level }: Record<string, unknown>) => level);
    await testEnv.DB.prepare('UPDATE reports SET content = ? WHERE assessment_id = ?').bind(JSON.stringify(stored), assessment.id).run();

    const renamed = await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'ゆいか' }) });
    expect(renamed.status).toBe(200);

    const response = await request(client, `/assessments/${assessment.id}/report`);
    expect(response.status).toBe(200);
    const { report } = reportResponseSchema.parse(await response.json());
    // 作り直していれば、今の名前と今の TUNING_NOTES になる。
    expect(report.header.childName).toBe('ゆい');
    expect(report.tuning).toEqual([{ key: 'retiredKey', label: '決まった項目', note: '決まった' }]);
  });

  it('性別つきで登録でき、最初のレポート前なら下書きと共有先ごと削除する', async () => {
    const owner = await createTestClient();
    const member = await createTestClient();
    await onboard(owner);
    await onboard(member);

    const createResponse = await request(owner, '/children', {
      method: 'POST',
      body: JSON.stringify({
        name: 'ひなた',
        honorific: 'kun',
        gender: 'girl',
        gradeCode: 'e1',
        joinedMonth: '2026-09',
        memberNumber: 'CR12345',
      }),
    });
    expect(createResponse.status).toBe(201);
    const child = childResponseSchema.parse(await createResponse.json()).child;
    expect(child).toMatchObject({ honorific: 'kun', gender: 'girl' });

    expect((await request(member, '/children/import', {
      method: 'POST',
      body: JSON.stringify({ code: child.shareCode }),
    })).status).toBe(200);
    const draftResponse = await request(owner, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    const draft = assessmentCreateResponseSchema.parse(await draftResponse.json()).assessment;

    expect((await request(owner, `/children/${child.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await request(member, `/children/${child.id}`)).status).toBe(404);
    expect((await request(owner, `/assessments/${draft.id}`)).status).toBe(404);
  });

  it('membership のないコーチを403にし、2種類の共有コードを正しく処理する', async () => {
    const owner = await createTestClient();
    const nextOwner = await createTestClient();
    await onboard(owner);
    await onboard(nextOwner);
    const child = await createChild(owner, 'はる');

    const forbiddenResponse = await request(nextOwner, `/children/${child.id}`);
    expect(forbiddenResponse.status).toBe(403);

    const memberImport = await request(nextOwner, '/children/import', {
      method: 'POST',
      body: JSON.stringify({ code: child.shareCode }),
    });
    expect(memberImport.status).toBe(200);
    const memberImportResult = childImportResponseSchema.parse(await memberImport.json());
    expect(memberImportResult).toMatchObject({
      child: { role: 'member' },
      ownershipTransferred: false,
    });
    expect(memberImportResult.child.ownerShareCode).toBeUndefined();

    const ownerImport = await request(nextOwner, '/children/import', {
      method: 'POST',
      body: JSON.stringify({ code: child.ownerShareCode }),
    });
    expect(ownerImport.status).toBe(200);
    expect(childImportResponseSchema.parse(await ownerImport.json())).toMatchObject({
      child: { role: 'owner' },
      ownershipTransferred: true,
    });

    const formerOwnerDetail = await request(owner, `/children/${child.id}`);
    expect(childDetailResponseSchema.parse(await formerOwnerDetail.json()).child.role).toBe('member');
    expect((await request(owner, `/children/${child.id}`, { method: 'DELETE' })).status).toBe(403);
  });

  it('アーカイブ中は一覧から外して書き込みを拒否し、復元後に下書きを破棄できる', async () => {
    const client = await createTestClient();
    await onboard(client);
    const child = await createChild(client, 'あおい');
    const createResponse = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    const assessment = assessmentCreateResponseSchema.parse(await createResponse.json()).assessment;

    const archiveResponse = await request(client, `/children/${child.id}/archive`, { method: 'POST' });
    expect(archiveResponse.status).toBe(200);
    expect(childDetailResponseSchema.parse(await archiveResponse.json()).child.archivedAt).not.toBeNull();

    const activeResponse = await request(client, '/children');
    expect(childrenResponseSchema.parse(await activeResponse.json()).children.some(({ id }) => id === child.id)).toBe(false);
    const archivedResponse = await request(client, '/children?archived=1');
    expect(childrenResponseSchema.parse(await archivedResponse.json()).children.some(({ id }) => id === child.id)).toBe(true);

    const archivedPatch = await request(client, `/assessments/${assessment.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: { observationNotes: { post: '保存できない内容' } }, updatedAt: assessment.updatedAt }),
    });
    expect(archivedPatch.status).toBe(409);

    const restoreResponse = await request(client, `/children/${child.id}/unarchive`, { method: 'POST' });
    expect(restoreResponse.status).toBe(200);
    const draftDeletion = await request(client, `/assessments/${assessment.id}`, { method: 'DELETE' });
    expect(draftDeletion.status).toBe(204);
  });

  it('会員番号は登録で必須にし、「CR」＋半角数字（桁数は問わない）だけを受け付け、あとから直せる', async () => {
    const client = await createTestClient();
    await onboard(client);
    const input = { name: 'かい', honorific: 'kun', gradeCode: 'e1', joinedMonth: '2026-09' };
    for (const body of [
      input,
      { ...input, memberNumber: '12345' },
      { ...input, memberNumber: 'CR' },
      { ...input, memberNumber: 'CR1234A' },
      { ...input, memberNumber: `CR${'1'.repeat(21)}` },
    ]) {
      const response = await request(client, '/children', { method: 'POST', body: JSON.stringify(body) });
      expect(response.status).toBe(400);
    }

    // 全角・小文字で届いてもそろえて保存する。
    const created = await request(client, '/children', { method: 'POST', body: JSON.stringify({ ...input, memberNumber: 'ｃｒ０１２３４' }) });
    expect(created.status).toBe(201);
    const child = childResponseSchema.parse(await created.json()).child;
    expect(child.memberNumber).toBe('CR01234');

    expect((await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber: 'CR' }) })).status).toBe(400);
    expect((await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber: 'CR12-34' }) })).status).toBe(400);
    // 5桁でなくても（6桁・4桁でも）直せる。
    for (const memberNumber of ['CR876543', 'CR8765']) {
      const patched = await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber }) });
      expect(patched.status).toBe(200);
      expect(childDetailResponseSchema.parse(await patched.json()).child.memberNumber).toBe(memberNumber);
    }
  });

  it('学年は高校卒業以上も選べ、前の年度の高校3年生として保存する。あとから学年を直せる', async () => {
    const client = await createTestClient();
    await onboard(client);
    const input = { name: 'りく', honorific: 'kun', joinedMonth: '2026-09', memberNumber: 'CR12345' };
    expect((await request(client, '/children', { method: 'POST', body: JSON.stringify({ ...input, gradeCode: 'adult' }) })).status).toBe(400);

    const created = await request(client, '/children', { method: 'POST', body: JSON.stringify({ ...input, gradeCode: 'graduated' }) });
    expect(created.status).toBe(201);
    const child = childResponseSchema.parse(await created.json()).child;
    const year = schoolYear(todayInJst());
    expect(child).toMatchObject({ gradeCode: 'h3', gradeBaseYear: year - 1, grade: { code: 'graduated', name: '高校卒業以上', graduated: true } });

    const toHighSchool = await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ gradeCode: 'h3' }) });
    expect(childDetailResponseSchema.parse(await toHighSchool.json()).child).toMatchObject({ gradeCode: 'h3', gradeBaseYear: year, grade: { code: 'h3' } });
    const backToGraduated = await request(client, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ gradeCode: 'graduated' }) });
    expect(childDetailResponseSchema.parse(await backToGraduated.json()).child).toMatchObject({ gradeCode: 'h3', gradeBaseYear: year - 1, grade: { code: 'graduated' } });
  });

  it('存在しない年月とマスタ外のつまずきを400で拒否する', async () => {
    const client = await createTestClient();
    await onboard(client);
    const invalidChild = await request(client, '/children', {
      method: 'POST',
      body: JSON.stringify({
        name: '無効年月',
        honorific: 'san',
        gradeCode: 'e1',
        joinedMonth: '2026-13',
        memberNumber: 'CR12345',
      }),
    });
    expect(invalidChild.status).toBe(400);

    const child = await createChild(client, '入力検証');
    const createResponse = await request(client, `/children/${child.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    const assessment = assessmentCreateResponseSchema.parse(await createResponse.json()).assessment;
    const invalidAssessment = await request(client, `/assessments/${assessment.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        assessedOn: '2026-09-31',
        data: { observations: { post: ['マスタにない見えた動作'] } },
        updatedAt: assessment.updatedAt,
      }),
    });
    expect(invalidAssessment.status).toBe(400);
  });

  it(`担当が${MAX_ACTIVE_CHILDREN_PER_COACH}名に達したら、登録・取り込み・復元を409で止める`, async () => {
    const client = await createTestClient();
    const other = await createTestClient();
    await onboard(client);
    await onboard(other);
    const coachId = meResponseSchema.parse(await (await request(client, '/me')).json()).id;
    const otherChild = await createChild(other, 'ほかの担当');
    const archivedChild = await createChild(client, 'あとで復元');
    expect((await request(client, `/children/${archivedChild.id}/archive`, { method: 'POST' })).status).toBe(200);

    const now = new Date().toISOString();
    // 100名分をAPIで登録すると遅いので、担当の行だけ直接入れる。
    const shareCode = () => generateShareCode(crypto.getRandomValues(new Uint8Array(8)));
    const statements = Array.from({ length: MAX_ACTIVE_CHILDREN_PER_COACH }, (_, index) => {
      const id = crypto.randomUUID();
      return [
        testEnv.DB.prepare(`INSERT INTO children (id, share_code, owner_share_code, created_by, name, honorific, gender,
          grade_code, grade_base_year, joined_month, ext_unlocked, archived_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 'chan', 'unspecified', 'k2', 2026, '2026-01', 0, NULL, ?, ?)`)
          .bind(id, shareCode(), shareCode(), coachId, `上限${index}`, now, now),
        testEnv.DB.prepare(`INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, 'owner', ?)`)
          .bind(id, coachId, now),
      ];
    }).flat();
    await testEnv.DB.batch(statements);

    const createResponse = await request(client, '/children', {
      method: 'POST',
      body: JSON.stringify({ name: '上限超え', honorific: 'chan', gradeCode: 'k2', joinedMonth: '2026-09', memberNumber: 'CR12345' }),
    });
    expect(createResponse.status).toBe(409);
    await expect(createResponse.json()).resolves.toMatchObject({
      error: { code: 'conflict', message: expect.stringContaining(`${MAX_ACTIVE_CHILDREN_PER_COACH}名まで`) },
    });
    const importResponse = await request(client, '/children/import', {
      method: 'POST',
      body: JSON.stringify({ code: otherChild.shareCode }),
    });
    expect(importResponse.status).toBe(409);
    expect((await request(client, `/children/${archivedChild.id}/unarchive`, { method: 'POST' })).status).toBe(409);
    expect(childrenResponseSchema.parse(await (await request(client, '/children')).json()).children)
      .toHaveLength(MAX_ACTIVE_CHILDREN_PER_COACH);
  });

  it('レポートのHTMLをPDFにして返し、担当外・未完了・生成失敗を分けて返す', async () => {
    const pdfBytes = new Uint8Array(new TextEncoder().encode('%PDF-1.7 test'));
    const rendered: { html: string; pages: string[] }[] = [];
    const owner = await createTestClient({
      renderPdf: async (_env, html, outputs) => {
        rendered.push({ html, pages: outputs.map((output) => output.pages) });
        return outputs.map(() => pdfBytes);
      },
    });
    const stranger = await createTestClient();
    await onboard(owner);
    await onboard(stranger);
    const child = await createChild(owner, 'れん');
    const assessment = await createCompletedAssessment(owner, child.id);
    const html = '<!doctype html><html lang="ja"><body><section class="sheet">れん</section></body></html>';

    const pdfResponse = await request(owner, `/assessments/${assessment.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html }),
    });
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get('Content-Type')).toBe('application/pdf');
    expect(pdfResponse.headers.get('Cache-Control')).toBe('no-store');
    expect(new Uint8Array(await pdfResponse.arrayBuffer())).toEqual(pdfBytes);
    // ダウンロードは送られた紙面（保護者向け）の全ページを書き出す。
    expect(rendered).toEqual([{ html, pages: ['all'] }]);

    const emptyResponse = await request(owner, `/assessments/${assessment.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html: '' }),
    });
    expect(emptyResponse.status).toBe(400);
    const oversizedResponse = await request(owner, `/assessments/${assessment.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html: 'a'.repeat(REPORT_PDF_HTML_MAX_LENGTH + 1) }),
    });
    expect(oversizedResponse.status).toBe(400);

    const strangerResponse = await request(stranger, `/assessments/${assessment.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html }),
    });
    expect(strangerResponse.status).toBe(403);
    const unknownResponse = await request(owner, '/assessments/unknown-assessment/report/pdf', {
      method: 'POST',
      body: JSON.stringify({ html }),
    });
    expect(unknownResponse.status).toBe(404);

    // レポートのない下書きはPDFにできない。
    const draftChild = await createChild(owner, 'そら');
    const draftResponse = await request(owner, `/children/${draftChild.id}/assessments`, {
      method: 'POST',
      body: JSON.stringify({ unlockExt: false }),
    });
    const draft = assessmentCreateResponseSchema.parse(await draftResponse.json()).assessment;
    const draftPdfResponse = await request(owner, `/assessments/${draft.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html }),
    });
    expect(draftPdfResponse.status).toBe(404);
    expect(rendered).toHaveLength(1);

    const failing = await createTestClient({
      renderPdf: async () => {
        throw new Error('browser unavailable');
      },
    });
    await onboard(failing);
    const failingChild = await createChild(failing, 'みお');
    const failingAssessment = await createCompletedAssessment(failing, failingChild.id);
    const failedResponse = await request(failing, `/assessments/${failingAssessment.id}/report/pdf`, {
      method: 'POST',
      body: JSON.stringify({ html }),
    });
    expect(failedResponse.status).toBe(500);
    await expect(failedResponse.json()).resolves.toEqual({
      error: { code: 'internal', message: 'PDFを作成できませんでした。少し待ってからもう一度お試しください。' },
    });
  });
});
