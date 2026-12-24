import {
  assessmentCreateResponseSchema,
  assessmentResponseSchema,
  childDetailResponseSchema,
  childDriveFolderResponseSchema,
  coachDriveFolderResponseSchema,
  childImportResponseSchema,
  childResponseSchema,
  meResponseSchema,
  reportDriveEventSchema,
  reportResponseSchema,
  type ReportDriveEvent,
} from '@papamo/shared';
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

import { DRIVE_BUSY_MESSAGE, DRIVE_SETUP_MESSAGE, GoogleDriveError, type DriveConnector } from '../services/google-drive';
import type { ReportPdfRenderer } from '../services/report-pdf';
import { saveReportPdfs } from '../services/report-drive';
import {
  createChild,
  createCompletedAssessment,
  createTestClient,
  onboard,
  request,
  testEnv,
  type TestClient,
} from '../test-utils/api-client';
import { FakeDrive } from '../test-utils/fake-drive';

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

const COACH_HTML = '<!doctype html><html><body><section class="sheet" data-coach-only>コーチ用</section><section class="sheet">本体</section></body></html>';

/** 書き出したページの範囲・文書名と HTML を PDF の中身にして、どちらのPDFがどこに保存されたかを見分ける。 */
const echoPdf: ReportPdfRenderer = async (_env, html, outputs, progress) => {
  progress?.onLaunched?.();
  return outputs.map((output, index) => {
    progress?.onOutputStart?.(index);
    return new Uint8Array(new TextEncoder().encode(`${output.pages}|${output.title}|${html}`));
  });
};

function driveClient(drive: FakeDrive, options: { renderPdf?: ReportPdfRenderer; admin?: boolean } = {}) {
  const connector: DriveConnector = () => drive.connection();
  return createTestClient({ drive: connector, renderPdf: options.renderPdf ?? echoPdf, admin: options.admin ?? false });
}

async function fetchReport(client: TestClient, assessmentId: string) {
  const response = await request(client, `/assessments/${assessmentId}/report`);
  expect(response.status).toBe(200);
  return reportResponseSchema.parse(await response.json());
}

function saveToDrive(client: TestClient, assessmentId: string, generatedAt: string, executionContext?: ExecutionContext) {
  return request(client, `/assessments/${assessmentId}/report/drive`, {
    method: 'POST',
    body: JSON.stringify({ generatedAt, html: COACH_HTML }),
  }, executionContext);
}

/** 保存APIが1行ずつ返す途中経過を読む。確認を済ませた後は 200 で返し始める。 */
async function driveEvents(response: Response): Promise<ReportDriveEvent[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toContain('application/x-ndjson');
  // workerd は text/* 以外の本文を .text() で読むと警告するため、バイト列から読む。
  const text = new TextDecoder().decode(await response.arrayBuffer());
  return text.trim().split('\n').map((line) => reportDriveEventSchema.parse(JSON.parse(line)));
}

/** 保存して、最後の行（done）の保存状態を返す。 */
async function savedDrive(response: Response | Promise<Response>) {
  const last = (await driveEvents(await response)).at(-1);
  if (last?.type !== 'done') throw new Error(`保存に失敗しました: ${JSON.stringify(last)}`);
  return last.drive;
}

/** 完了済みの回の入力を少し変えて、レポートを更新する。 */
async function updateReport(client: TestClient, assessmentId: string) {
  const current = assessmentResponseSchema.parse(await (await request(client, `/assessments/${assessmentId}`)).json()).assessment;
  const patched = await request(client, `/assessments/${assessmentId}`, {
    method: 'PATCH',
    body: JSON.stringify({ data: { ...current.data, observationNotes: { post: '更新' } }, updatedAt: current.updatedAt }),
  });
  const saved = assessmentResponseSchema.parse(await patched.json()).assessment;
  const completed = await request(client, `/assessments/${assessmentId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ updatedAt: saved.updatedAt }),
  });
  expect(completed.status).toBe(200);
}

function idFromUrl(url: string | null) {
  return url?.split('/').filter(Boolean).find((_, index, parts) => parts[index - 1] === 'folders' || parts[index - 1] === 'd') ?? null;
}

describe('Googleドライブへのレポート保存', () => {
  it('オーナーのコーチフォルダの下にお子さまのフォルダを作り、保護者向けとコーチ向けを保存する', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner, 'さとう');
    const child = await createChild(owner, 'れん');
    const assessment = await createCompletedAssessment(owner, child.id);

    // お子さまのフォルダは登録した時点でできていて、PDFはまだ無い。
    const before = await fetchReport(owner, assessment.id);
    expect(before.drive).toMatchObject({ parentFileUrl: null, coachFileUrl: null, savedAt: null, upToDate: false });
    expect(before.drive?.folderUrl).not.toBeNull();

    const events = await driveEvents(await saveToDrive(owner, assessment.id, before.report.generatedAt));
    // 段階に入るたびに知らせ、最後に保存状態を返す。
    expect(events.map((event) => (event.type === 'step' ? event.step : event.type))).toEqual(['renderParent', 'renderCoach', 'upload', 'done']);
    const last = events.at(-1);
    if (last?.type !== 'done') throw new Error('保存が終わっていません。');
    const saved = last.drive;
    expect(saved.upToDate).toBe(true);

    const [coachFolder] = drive.live(drive.rootFolderId, 'folder');
    // メールアドレスはドメインまで出さず、@ より前だけを添える。
    expect(coachFolder?.name).toBe(`さとうコーチ（${owner.coachId}）`);
    // コーチには自分のフォルダの閲覧権限だけを付ける。
    expect(drive.shares).toEqual([{ id: coachFolder!.id, email: owner.email }]);
    const [childFolder] = drive.live(coachFolder!.id, 'folder');
    // 他の台帳と突き合わせやすいよう、フォルダ名とファイル名の先頭に会員番号を置く。
    expect(childFolder?.name).toBe('CR12345_れんちゃん');
    const files = drive.live(childFolder!.id, 'pdf');
    const title = 'CR12345_のびしろ発見レポート_れんちゃん_第1回';
    expect(files.map((file) => file.name).sort()).toEqual([`${title}.pdf`, `${title}_コーチ用.pdf`]);
    // 紙面は1回だけ送り、保護者向けはコーチ用の紙面を除いたページを、文書名をそれぞれの名前にして書き出す。
    expect(new TextDecoder().decode(drive.items.get(idFromUrl(saved.coachFileUrl)!)!.content)).toBe(`all|${title}_コーチ用|${COACH_HTML}`);
    expect(new TextDecoder().decode(drive.items.get(idFromUrl(saved.parentFileUrl)!)!.content)).toBe(`parent|${title}|${COACH_HTML}`);
    expect(idFromUrl(saved.folderUrl)).toBe(childFolder!.id);
    expect(saved.folderUrl).toBe(before.drive?.folderUrl);

    expect((await fetchReport(owner, assessment.id)).drive).toEqual(saved);
    const me = meResponseSchema.parse(await (await request(owner, '/me')).json());
    expect(idFromUrl(me.driveFolderUrl)).toBe(coachFolder!.id);
    const detail = childDetailResponseSchema.parse(await (await request(owner, `/children/${child.id}`)).json()).child;
    expect(detail.driveFolderUrl).toBe(saved.folderUrl);
  });

  it('レポートを更新したら保存し直しを促し、同じファイルを上書きしてリンクを変えない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'そら');
    const assessment = await createCompletedAssessment(owner, child.id);
    const first = await fetchReport(owner, assessment.id);
    const saved = await savedDrive(saveToDrive(owner, assessment.id, first.report.generatedAt));

    await updateReport(owner, assessment.id);
    const updated = await fetchReport(owner, assessment.id);
    expect(updated.drive?.upToDate).toBe(false);
    expect(updated.drive?.coachFileUrl).toBe(saved.coachFileUrl);

    // 画面に出していた古い版で、新しいレポートを上書きしない。
    const stale = await saveToDrive(owner, assessment.id, first.report.generatedAt);
    expect(stale.status).toBe(409);

    const resaved = await savedDrive(saveToDrive(owner, assessment.id, updated.report.generatedAt));
    expect(resaved).toMatchObject({ upToDate: true, coachFileUrl: saved.coachFileUrl, parentFileUrl: saved.parentFileUrl });
    expect([...drive.items.values()].filter((item) => item.kind === 'pdf')).toHaveLength(2);
    expect([...drive.items.values()].filter((item) => item.kind === 'folder')).toHaveLength(3);
  });

  it('会員番号やお名前を直したら、次の保存でフォルダとファイルの名前を合わせる', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'そら', 'CR00000');
    const assessment = await createCompletedAssessment(owner, child.id);
    const first = await savedDrive(saveToDrive(owner, assessment.id, (await fetchReport(owner, assessment.id)).report.generatedAt));

    const patched = await request(owner, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber: 'CR24680' }) });
    expect(patched.status).toBe(200);
    await updateReport(owner, assessment.id);
    const updated = await fetchReport(owner, assessment.id);
    expect(updated.memberNumber).toBe('CR24680');
    const resaved = await savedDrive(saveToDrive(owner, assessment.id, updated.report.generatedAt));

    expect(resaved).toMatchObject({ folderUrl: first.folderUrl, coachFileUrl: first.coachFileUrl, parentFileUrl: first.parentFileUrl });
    const folderId = idFromUrl(resaved.folderUrl)!;
    expect(drive.items.get(folderId)?.name).toBe('CR24680_そらちゃん');
    expect(drive.live(folderId, 'pdf').map((file) => file.name).sort())
      .toEqual(['CR24680_のびしろ発見レポート_そらちゃん_第1回.pdf', 'CR24680_のびしろ発見レポート_そらちゃん_第1回_コーチ用.pdf']);
  });

  it('会員番号を入れる前のフォルダは名前もPDFも変えずに残し、次の保存から新しいフォルダに作る', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'みな', 'CR13572');
    const assessment = await createCompletedAssessment(owner, child.id);
    const first = await savedDrive(saveToDrive(owner, assessment.id, (await fetchReport(owner, assessment.id)).report.generatedAt));
    // 会員番号を入れる前の名前のフォルダとPDFにし、マイグレーション 0009 と同じくお子さまのフォルダの記録を外す。
    const legacyFolderId = idFromUrl(first.folderUrl)!;
    drive.items.get(legacyFolderId)!.name = 'みなちゃん_7K3Q';
    for (const file of drive.live(legacyFolderId, 'pdf')) file.name = file.name.replace('CR13572_のびしろ発見レポート_みなちゃん', 'のびしろ発見レポート_みなちゃん_7K3Q');
    const legacyFiles = drive.live(legacyFolderId, 'pdf').map((file) => ({ ...file }));
    await testEnv.DB.prepare('UPDATE children SET drive_folder_id = NULL WHERE id = ?').bind(child.id).run();

    // 過去のレポートの画面からは、元のフォルダのPDFをそのまま開ける。
    const before = await fetchReport(owner, assessment.id);
    expect(before.drive).toMatchObject({ folderUrl: null, parentFileUrl: first.parentFileUrl, coachFileUrl: first.coachFileUrl, upToDate: true });

    await updateReport(owner, assessment.id);
    const resaved = await savedDrive(saveToDrive(owner, assessment.id, (await fetchReport(owner, assessment.id)).report.generatedAt));

    const newFolderId = idFromUrl(resaved.folderUrl)!;
    expect(newFolderId).not.toBe(legacyFolderId);
    expect(drive.items.get(newFolderId)).toMatchObject({ name: 'CR13572_みなちゃん', parents: drive.items.get(legacyFolderId)!.parents });
    expect(drive.live(newFolderId, 'pdf').map((file) => file.name).sort())
      .toEqual(['CR13572_のびしろ発見レポート_みなちゃん_第1回.pdf', 'CR13572_のびしろ発見レポート_みなちゃん_第1回_コーチ用.pdf']);
    expect(resaved.coachFileUrl).not.toBe(first.coachFileUrl);
    // 元のフォルダは名前も中身もそのまま。
    expect(drive.items.get(legacyFolderId)?.name).toBe('みなちゃん_7K3Q');
    expect(drive.live(legacyFolderId, 'pdf')).toEqual(legacyFiles);
    const detail = childDetailResponseSchema.parse(await (await request(owner, `/children/${child.id}`)).json()).child;
    expect(detail.driveFolderUrl).toBe(resaved.folderUrl);
  });

  it('取り込んだコーチも保存でき、保存先はオーナーのフォルダのまま。オーナー移譲でフォルダごと移る', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const member = await driveClient(drive);
    const nextOwner = await driveClient(drive);
    await onboard(owner, 'さとう');
    await onboard(member, 'たなか');
    await onboard(nextOwner, 'すずき');
    const child = await createChild(owner, 'みお');
    const assessment = await createCompletedAssessment(owner, child.id);
    const ownerCode = childDetailResponseSchema.parse(await (await request(owner, `/children/${child.id}`)).json()).child.ownerShareCode;

    expect((await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: child.shareCode }) })).status).toBe(200);
    const report = await fetchReport(member, assessment.id);
    const saved = await savedDrive(saveToDrive(member, assessment.id, report.report.generatedAt));
    const [ownerFolder] = drive.live(drive.rootFolderId, 'folder');
    expect(ownerFolder?.name).toBe(`さとうコーチ（${owner.coachId}）`);
    expect(drive.shares.map((share) => share.email)).toEqual([owner.email]);
    // 取り込んだだけのコーチにも、フォルダへのリンクは出す（開けるかは Drive 上の共有しだい）。
    const memberDetail = childDetailResponseSchema.parse(await (await request(member, `/children/${child.id}`)).json()).child;
    expect(memberDetail.driveFolderUrl).toBe(saved.folderUrl);

    const imported = await request(nextOwner, '/children/import', { method: 'POST', body: JSON.stringify({ code: ownerCode }) });
    expect(childImportResponseSchema.parse(await imported.json()).ownershipTransferred).toBe(true);
    const nextOwnerFolder = drive.live(drive.rootFolderId, 'folder').find((folder) => folder.name.includes(nextOwner.coachId));
    expect(nextOwnerFolder).toBeDefined();
    expect(drive.shares).toContainEqual({ id: nextOwnerFolder!.id, email: nextOwner.email });
    const childFolderId = idFromUrl(saved.folderUrl)!;
    expect(drive.items.get(childFolderId)?.parents).toEqual([nextOwnerFolder!.id]);
    expect(drive.live(ownerFolder!.id)).toHaveLength(0);
  });

  it('Drive 上でお子さまのフォルダが消されていたら作り直して保存する', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'ゆい');
    const assessment = await createCompletedAssessment(owner, child.id);
    const report = await fetchReport(owner, assessment.id);
    const first = await savedDrive(saveToDrive(owner, assessment.id, report.report.generatedAt));
    drive.items.get(idFromUrl(first.folderUrl)!)!.trashed = true;

    const second = await savedDrive(saveToDrive(owner, assessment.id, report.report.generatedAt));
    expect(second.folderUrl).not.toBe(first.folderUrl);
    expect(second.coachFileUrl).not.toBe(first.coachFileUrl);
    expect(drive.live(idFromUrl(second.folderUrl)!, 'pdf')).toHaveLength(2);
  });

  it('同時に保存してもフォルダとファイルを二重に作らない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    // 登録時にフォルダを作れなかったことにして、フォルダの作成も同時に進める。
    drive.failWith = new GoogleDriveError('create_folder', 503, 'backendError');
    const child = await createChild(owner, 'はる');
    drive.failWith = null;
    expect(drive.live(drive.rootFolderId)).toHaveLength(0);
    const assessment = await createCompletedAssessment(owner, child.id);
    const { report } = await fetchReport(owner, assessment.id);
    const pdfs = { parent: new Uint8Array([1]), coach: new Uint8Array([2]) };

    const results = await Promise.all([1, 2, 3].map(() => saveReportPdfs(testEnv, drive.connection(), {
      assessmentId: assessment.id,
      generatedAt: report.generatedAt,
      pdfs,
    })));

    const [coachFolder, ...extraCoachFolders] = drive.live(drive.rootFolderId, 'folder');
    expect(extraCoachFolders).toHaveLength(0);
    const childFolders = drive.live(coachFolder!.id, 'folder');
    expect(childFolders).toHaveLength(1);
    expect(drive.live(childFolders[0]!.id, 'pdf')).toHaveLength(2);
    // 競合に負けた側が作ったものはゴミ箱へ移している（同時に進んだことの確認）。
    expect([...drive.items.values()].filter((item) => item.trashed).length).toBeGreaterThan(0);
    const final = await fetchReport(owner, assessment.id);
    expect(results.map((result) => result.coachFileUrl)).toContain(final.drive?.coachFileUrl);
  });

  it('担当外・レポートなし・未設定・失敗を分けて返す', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const stranger = await driveClient(drive);
    await onboard(owner);
    await onboard(stranger);
    const child = await createChild(owner, 'こう');
    const assessment = await createCompletedAssessment(owner, child.id);
    const { report } = await fetchReport(owner, assessment.id);

    expect((await saveToDrive(stranger, assessment.id, report.generatedAt)).status).toBe(403);
    expect((await saveToDrive(owner, 'unknown-assessment', report.generatedAt)).status).toBe(404);
    const draftChild = await createChild(owner, 'なぎ');
    const draft = await request(owner, `/children/${draftChild.id}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) });
    const draftId = assessmentCreateResponseSchema.parse(await draft.json()).assessment.id;
    expect((await saveToDrive(owner, draftId, report.generatedAt)).status).toBe(404);
    expect((await request(owner, `/assessments/${assessment.id}/report/drive`, {
      method: 'POST',
      body: JSON.stringify({ generatedAt: report.generatedAt, html: '' }),
    })).status).toBe(400);

    // 保存を設定していない環境では、状態は null で保存APIは404。
    const disabled = await createTestClient();
    await onboard(disabled);
    const disabledChild = await createChild(disabled, 'りく');
    const disabledAssessment = await createCompletedAssessment(disabled, disabledChild.id);
    const disabledReport = await fetchReport(disabled, disabledAssessment.id);
    expect(disabledReport.drive).toBeNull();
    expect((await saveToDrive(disabled, disabledAssessment.id, disabledReport.report.generatedAt)).status).toBe(404);

    const failingPdf = await driveClient(drive, { renderPdf: async () => { throw new Error('browser unavailable'); } });
    await onboard(failingPdf);
    const failingChild = await createChild(failingPdf, 'まお');
    const failingAssessment = await createCompletedAssessment(failingPdf, failingChild.id);
    const failingReport = await fetchReport(failingPdf, failingAssessment.id);
    // 返し始めた後の失敗はステータスにできないため、最後の行で知らせる。
    const pdfFailed = await driveEvents(await saveToDrive(failingPdf, failingAssessment.id, failingReport.report.generatedAt));
    expect(pdfFailed.at(-1)).toEqual({
      type: 'error',
      error: { code: 'internal', message: 'PDFを作成できませんでした。少し待ってからもう一度お試しください。' },
    });

    drive.failWith = new GoogleDriveError('create_folder', 403, 'insufficientFilePermissions');
    const driveFailed = await driveEvents(await saveToDrive(owner, assessment.id, report.generatedAt));
    expect(driveFailed.at(-1)).toEqual({
      type: 'error',
      error: { code: 'internal', message: 'Googleドライブの保存先に書き込めませんでした。管理者に共有ドライブの設定を確認してもらってください。' },
    });
    expect((await fetchReport(owner, assessment.id)).drive?.upToDate).toBe(false);
  });

  it('PDFを作っている間にレポートが更新されたら、古い紙面で上書きせず最後の行で知らせる', async () => {
    const drive = new FakeDrive();
    const target: { client?: TestClient; assessmentId?: string } = {};
    // PDFを作り終える前に、別の画面でレポートを更新したことにする。
    const updateWhileRendering: ReportPdfRenderer = async (env, html, outputs, progress) => {
      await updateReport(target.client!, target.assessmentId!);
      return echoPdf(env, html, outputs, progress);
    };
    const owner = await driveClient(drive, { renderPdf: updateWhileRendering });
    await onboard(owner);
    const child = await createChild(owner, 'いと');
    const assessmentId = (await createCompletedAssessment(owner, child.id)).id;
    Object.assign(target, { client: owner, assessmentId });
    const { report } = await fetchReport(owner, assessmentId);

    const events = await driveEvents(await saveToDrive(owner, assessmentId, report.generatedAt));
    expect(events.at(-1)).toEqual({
      type: 'error',
      error: { code: 'conflict', message: 'レポートが更新されたため、保存を取りやめました。画面を読み込み直してください。' },
    });
    expect([...drive.items.values()].filter((item) => item.kind === 'pdf')).toHaveLength(0);
  });

  it('PDFを作り終える前に、始まった段階を先に返し、画面を閉じて通信が切れても保存は最後まで行う', async () => {
    const drive = new FakeDrive();
    let releaseRender: () => void = () => undefined;
    const rendering = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });
    const owner = await driveClient(drive, {
      renderPdf: async (env, html, outputs, progress) => {
        await rendering;
        return echoPdf(env, html, outputs, progress);
      },
    });
    await onboard(owner);
    const child = await createChild(owner, 'つむぎ');
    const assessment = await createCompletedAssessment(owner, child.id);
    const { report } = await fetchReport(owner, assessment.id);

    const executionContext = createExecutionContext();
    const response = await saveToDrive(owner, assessment.id, report.generatedAt, executionContext);
    expect(response.status).toBe(200);
    // PDFを作っている途中でも、最初の段階はもう届いている（まとめて返していない）。
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    expect(JSON.parse(new TextDecoder().decode(value).trim())).toEqual({ type: 'step', step: 'renderParent' });
    await reader.cancel();
    releaseRender();
    await waitOnExecutionContext(executionContext);

    expect((await fetchReport(owner, assessment.id)).drive?.upToDate).toBe(true);
  });
});

describe('お子さまの登録・登録情報の変更・削除とGoogleドライブのフォルダ', () => {
  function childFolderOf(drive: FakeDrive, coach: TestClient) {
    const coachFolder = drive.live(drive.rootFolderId, 'folder').find((folder) => folder.name.includes(coach.coachId));
    return coachFolder ? drive.live(coachFolder.id, 'folder') : [];
  }

  async function childDetail(client: TestClient, childId: string) {
    return childDetailResponseSchema.parse(await (await request(client, `/children/${childId}`)).json()).child;
  }

  it('登録した時点でオーナーのフォルダの下にお子さまのフォルダを作り、応答の後も最後まで作る', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner, 'さとう');

    const executionContext = createExecutionContext();
    const response = await request(owner, '/children', {
      method: 'POST',
      body: JSON.stringify({ name: 'あおい', honorific: 'kun', gradeCode: 'e1', joinedMonth: '2026-12', memberNumber: 'CR11111' }),
    }, executionContext);
    expect(response.status).toBe(201);
    await waitOnExecutionContext(executionContext);

    const [coachFolder] = drive.live(drive.rootFolderId, 'folder');
    expect(coachFolder?.name).toBe(`さとうコーチ（${owner.coachId}）`);
    expect(drive.shares).toEqual([{ id: coachFolder!.id, email: owner.email }]);
    const [childFolder, ...others] = drive.live(coachFolder!.id, 'folder');
    expect(others).toHaveLength(0);
    expect(childFolder?.name).toBe('CR11111_あおいくん');
    // 最初のレポートの前から、子どもページのリンクで開ける。
    const { child } = childResponseSchema.parse(await response.json());
    expect(idFromUrl((await childDetail(owner, child.id)).driveFolderUrl)).toBe(childFolder!.id);
  });

  it('管理者がほかのコーチをオーナーにして登録すると、フォルダはオーナーのフォルダの下にでき、管理者のフォルダは作られない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const admin = await driveClient(drive, { admin: true });
    await onboard(owner, 'さとう');
    await onboard(admin, '事務局');

    const executionContext = createExecutionContext();
    const response = await request(admin, '/admin/children', {
      method: 'POST',
      body: JSON.stringify({
        name: 'あおい', honorific: 'kun', gradeCode: 'e1', joinedMonth: '2026-12', memberNumber: 'CR11112', ownerCoachId: owner.coachId,
      }),
    }, executionContext);
    expect(response.status).toBe(201);
    await waitOnExecutionContext(executionContext);

    const coachFolders = drive.live(drive.rootFolderId, 'folder');
    expect(coachFolders.map((folder) => folder.name)).toEqual([`さとうコーチ（${owner.coachId}）`]);
    expect(drive.shares).toEqual([{ id: coachFolders[0]!.id, email: owner.email }]);
    expect(drive.live(coachFolders[0]!.id, 'folder').map((folder) => folder.name)).toEqual(['CR11112_あおいくん']);
  });

  it('続けて登録してもコーチのフォルダは1つにまとまる', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);

    await Promise.all(['いち', 'に', 'さん'].map((name) => createChild(owner, name)));

    const coachFolders = drive.live(drive.rootFolderId, 'folder');
    expect(coachFolders).toHaveLength(1);
    expect(drive.live(coachFolders[0]!.id, 'folder').map((folder) => folder.name).sort())
      .toEqual(['CR12345_いちちゃん', 'CR12345_さんちゃん', 'CR12345_にちゃん']);
  });

  it('登録時に作れなくても登録はでき、最初のレポートを保存するときに作る', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    drive.failWith = new GoogleDriveError('create_folder', 503, 'backendError');
    const child = await createChild(owner, 'かい');
    drive.failWith = null;
    expect((await childDetail(owner, child.id)).driveFolderUrl).toBeNull();

    const assessment = await createCompletedAssessment(owner, child.id);
    const saved = await savedDrive(saveToDrive(owner, assessment.id, (await fetchReport(owner, assessment.id)).report.generatedAt));
    const [childFolder] = childFolderOf(drive, owner);
    expect(idFromUrl(saved.folderUrl)).toBe(childFolder!.id);
    expect(childFolder?.name).toBe('CR12345_かいちゃん');
  });

  it('お名前・敬称・会員番号を直したらフォルダ名をその場で合わせ、ほかの項目だけの変更では Drive に触れない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'ひな', 'CR00000');
    const [folder] = childFolderOf(drive, owner);
    expect(folder?.name).toBe('CR00000_ひなちゃん');

    const renamed = await request(owner, `/children/${child.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ memberNumber: 'CR54321', honorific: 'san' }),
    });
    expect(renamed.status).toBe(200);
    expect(drive.items.get(folder!.id)?.name).toBe('CR54321_ひなさん');

    const callsBefore = drive.calls;
    const regraded = await request(owner, `/children/${child.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ gradeCode: 'k3', joinedMonth: '2026-10', name: 'ひな' }),
    });
    expect(regraded.status).toBe(200);
    expect(drive.calls).toBe(callsBefore);
  });

  it('管理者が会員番号・お名前を直したときも、お子さまのフォルダの名前を合わせる', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const admin = await driveClient(drive, { admin: true });
    await onboard(owner);
    await onboard(admin, '事務局');
    const child = await createChild(owner, 'ひな');
    const [folder] = childFolderOf(drive, owner);

    const response = await request(admin, `/admin/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber: 'CR65432', name: 'ひなの' }) });
    expect(response.status).toBe(200);
    expect(drive.items.get(folder!.id)?.name).toBe('CR65432_ひなのちゃん');
  });

  it('フォルダを作る前に登録していたお子さまは、登録情報を直してもフォルダを作らない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'ゆう');
    // 登録時にフォルダを作るようにする前のお子さまと同じ状態にする。
    const [folder] = childFolderOf(drive, owner);
    drive.items.delete(folder!.id);
    await testEnv.DB.prepare('UPDATE children SET drive_folder_id = NULL WHERE id = ?').bind(child.id).run();

    const patched = await request(owner, `/children/${child.id}`, { method: 'PATCH', body: JSON.stringify({ memberNumber: 'CR77777' }) });
    expect(patched.status).toBe(200);
    expect(childFolderOf(drive, owner)).toHaveLength(0);
    expect((await childDetail(owner, child.id)).driveFolderUrl).toBeNull();
  });

  it('最初のレポートの前に削除したら、お子さまのフォルダをゴミ箱へ移す', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'りお');
    const kept = await createChild(owner, 'のこる');
    const [deletedFolder] = childFolderOf(drive, owner).filter((folder) => folder.name.includes('りお'));

    expect((await request(owner, `/children/${child.id}`, { method: 'DELETE' })).status).toBe(204);

    expect(drive.items.get(deletedFolder!.id)?.trashed).toBe(true);
    expect(childFolderOf(drive, owner).map((folder) => folder.name)).toEqual(['CR12345_のこるちゃん']);
    expect((await childDetail(owner, kept.id)).driveFolderUrl).not.toBeNull();
  });

  it('フォルダをゴミ箱へ移せなければ削除を止め、理由と次にすることを返す。もう一度押せば削除できる', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'そら');
    const [folder] = childFolderOf(drive, owner);

    drive.failOn.set('trash', new GoogleDriveError('trash', 503, 'backendError'));
    const busy = await request(owner, `/children/${child.id}`, { method: 'DELETE' });
    expect(busy.status).toBe(500);
    expect(await busy.json()).toEqual({ error: {
      code: 'internal',
      message: 'Googleドライブのフォルダをゴミ箱へ移せなかったため、削除を中止しました。少し待ってからもう一度お試しください。',
    } });
    expect((await request(owner, `/children/${child.id}`)).status).toBe(200);
    expect(drive.items.get(folder!.id)?.trashed).toBe(false);

    drive.failOn.set('trash', new GoogleDriveError('trash', 403, 'insufficientFilePermissions'));
    const setup = await request(owner, `/children/${child.id}`, { method: 'DELETE' });
    expect(setup.status).toBe(500);
    expect(((await setup.json()) as { error: { message: string } }).error.message)
      .toBe('Googleドライブのフォルダをゴミ箱へ移せなかったため、削除を中止しました。管理者に共有ドライブの設定を確認してもらってください。');

    drive.failOn.clear();
    expect((await request(owner, `/children/${child.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(drive.items.get(folder!.id)?.trashed).toBe(true);
  });

  it('フォルダが Drive 上で先に消されていても、そのまま削除できる', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const removed = await createChild(owner, 'なぎ');
    const trashed = await createChild(owner, 'いつき');
    for (const folder of childFolderOf(drive, owner)) {
      if (folder.name.includes('なぎ')) drive.items.delete(folder.id);
      else folder.trashed = true;
    }

    expect((await request(owner, `/children/${removed.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await request(owner, `/children/${trashed.id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('レポートを作ったお子さまは、Drive に触れずに 409 を返す', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'こう');
    await createCompletedAssessment(owner, child.id);
    const [folder] = childFolderOf(drive, owner);

    const callsBefore = drive.calls;
    expect((await request(owner, `/children/${child.id}`, { method: 'DELETE' })).status).toBe(409);
    expect(drive.calls).toBe(callsBefore);
    expect(drive.items.get(folder!.id)?.trashed).toBe(false);
  });
});

describe('Googleドライブのフォルダを開くリンク', () => {
  function coachFolderOf(drive: FakeDrive, coach: TestClient) {
    return drive.live(drive.rootFolderId, 'folder').find((folder) => folder.name.includes(coach.coachId));
  }

  async function openChild(client: TestClient, childId: string) {
    return request(client, `/children/${childId}/drive-folder`, { method: 'POST' });
  }

  async function openedChild(client: TestClient, childId: string) {
    const response = await openChild(client, childId);
    expect(response.status).toBe(200);
    return childDriveFolderResponseSchema.parse(await response.json());
  }

  /** 登録時にフォルダを作るようにする前のお子さま（フォルダの記録が無い）を作る。 */
  async function legacyChild(drive: FakeDrive, client: TestClient, name: string) {
    drive.failWith = new GoogleDriveError('create_folder', 503, 'backendError');
    const child = await createChild(client, name);
    drive.failWith = null;
    return child;
  }

  it('フォルダの無いお子さまでも、開いたときに作って URL を返す', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner, 'さとう');
    const child = await legacyChild(drive, owner, 'あお');

    const opened = await openedChild(owner, child.id);

    expect(opened.recreated).toBe(false);
    const coachFolder = coachFolderOf(drive, owner)!;
    const [childFolder] = drive.live(coachFolder.id, 'folder');
    expect(childFolder?.name).toBe('CR12345_あおちゃん');
    expect(idFromUrl(opened.url)).toBe(childFolder!.id);
    expect(drive.shares).toEqual([{ id: coachFolder.id, email: owner.email }]);
    expect(childDetailResponseSchema.parse(await (await request(owner, `/children/${child.id}`)).json()).child.driveFolderUrl)
      .toBe(opened.url);
  });

  it('Drive 上で名前を変えられたり別の場所へ移されたりしていたら、元の名前・場所に戻してから開く', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'めい');
    const coachFolder = coachFolderOf(drive, owner)!;
    const [folder] = drive.live(coachFolder.id, 'folder');
    folder!.name = '手で変えた名前';
    folder!.parents = [drive.rootFolderId];

    const opened = await openedChild(owner, child.id);

    expect(opened.recreated).toBe(false);
    expect(idFromUrl(opened.url)).toBe(folder!.id);
    expect(folder!.name).toBe('CR12345_めいちゃん');
    expect(folder!.parents).toEqual([coachFolder.id]);
  });

  it('フォルダがゴミ箱に移されていたら作り直し、作り直したことと、PDFを保存し直すことを伝える', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'ここ');
    const assessment = await createCompletedAssessment(owner, child.id);
    const first = await savedDrive(saveToDrive(owner, assessment.id, (await fetchReport(owner, assessment.id)).report.generatedAt));
    drive.items.get(idFromUrl(first.folderUrl)!)!.trashed = true;

    const opened = await openedChild(owner, child.id);

    expect(opened.recreated).toBe(true);
    expect(opened.url).not.toBe(first.folderUrl);
    // 前のフォルダにあったPDFは、レポートを開いたときに新しいフォルダへ保存し直す。
    const report = await fetchReport(owner, assessment.id);
    expect(report.drive).toMatchObject({ folderUrl: opened.url, upToDate: false, coachFileUrl: null });
    // 続けて開いても、もう作り直さない。
    expect(await openedChild(owner, child.id)).toEqual({ url: opened.url, recreated: false });
  });

  it('取り込んだコーチと担当していない管理者も開け、ほかのコーチは開けない', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const member = await driveClient(drive);
    const admin = await driveClient(drive, { admin: true });
    const stranger = await driveClient(drive);
    await Promise.all([onboard(owner), onboard(member), onboard(admin), onboard(stranger)]);
    const child = await legacyChild(drive, owner, 'れん');
    expect((await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: child.shareCode }) })).status).toBe(200);

    const byMember = await openedChild(member, child.id);
    // 保存先はオーナーのフォルダの下。共有するのはオーナーだけ。
    expect(drive.items.get(idFromUrl(byMember.url)!)?.parents).toEqual([coachFolderOf(drive, owner)!.id]);
    expect(drive.shares.map((share) => share.email)).toEqual([owner.email]);
    expect((await openedChild(admin, child.id)).url).toBe(byMember.url);
    expect((await openChild(stranger, child.id)).status).toBe(403);
    expect((await openChild(owner, 'missing-child')).status).toBe(404);
  });

  it('Drive が設定されていなければ 404、失敗したら理由と次にすることを返す', async () => {
    const plain = await createTestClient();
    await onboard(plain);
    const plainChild = await createChild(plain, 'ゆき');
    expect((await openChild(plain, plainChild.id)).status).toBe(404);

    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'はな');
    drive.failOn.set('get', new GoogleDriveError('get', 503, 'backendError'));
    const busy = await openChild(owner, child.id);
    expect(busy.status).toBe(500);
    expect(((await busy.json()) as { error: { message: string } }).error.message).toBe(DRIVE_BUSY_MESSAGE);

    drive.failOn.set('get', new GoogleDriveError('get', 403, 'insufficientFilePermissions'));
    const setup = await openChild(owner, child.id);
    expect(((await setup.json()) as { error: { message: string } }).error.message).toBe(DRIVE_SETUP_MESSAGE);
  });

  it('オーナーが開くときは自分のフォルダの共有まで済ませ、共有できなければ開かずに失敗を返す', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const member = await driveClient(drive);
    await onboard(owner);
    await onboard(member);
    const child = await legacyChild(drive, owner, 'つむぎ');
    expect((await request(member, '/children/import', { method: 'POST', body: JSON.stringify({ code: child.shareCode }) })).status).toBe(200);

    drive.failOn.set('shareAsReader', new GoogleDriveError('share', 403, 'insufficientFilePermissions'));
    // メンバーにはオーナーのフォルダの共有は関係ないので、共有に失敗しても開ける（次の機会に付け直す）。
    expect((await openChild(member, child.id)).status).toBe(200);
    expect(drive.shares).toHaveLength(0);
    expect((await openChild(owner, child.id)).status).toBe(500);

    drive.failOn.clear();
    expect((await openChild(owner, child.id)).status).toBe(200);
    expect(drive.shares).toEqual([{ id: coachFolderOf(drive, owner)!.id, email: owner.email }]);
  });

  it('名前の変更や移動を別の処理が先に済ませていて送り直しが失敗しても、目的の状態なら成功にする', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    await onboard(owner);
    const child = await createChild(owner, 'ひかり');
    const coachFolder = coachFolderOf(drive, owner)!;
    const [folder] = drive.live(coachFolder.id, 'folder');
    folder!.name = '手で変えた名前';

    // 先に同じ変更を済ませた処理がいる状態で、こちらの変更は失敗する。
    drive.beforeOperation = (operation, id) => {
      if (operation !== 'update' || id !== folder!.id) return;
      folder!.name = 'CR12345_ひかりちゃん';
      throw new GoogleDriveError('update', 400, 'badRequest');
    };
    expect((await openedChild(owner, child.id)).url).toContain(folder!.id);

    // 目的の状態になっていなければ、失敗のまま返す。
    folder!.name = '手で変えた名前';
    drive.beforeOperation = (operation, id) => {
      if (operation === 'update' && id === folder!.id) throw new GoogleDriveError('update', 400, 'badRequest');
    };
    expect((await openChild(owner, child.id)).status).toBe(500);
  });

  it('そろえている間にオーナーとお名前が変わっても、最後は DB のとおりの場所と名前に落ち着く', async () => {
    const drive = new FakeDrive();
    const owner = await driveClient(drive);
    const nextOwner = await driveClient(drive);
    await onboard(owner);
    await onboard(nextOwner);
    const child = await legacyChild(drive, owner, 'あさひ');
    expect((await request(nextOwner, '/children/import', { method: 'POST', body: JSON.stringify({ code: child.shareCode }) })).status).toBe(200);

    // フォルダを作る直前に、別のリクエストでオーナー移譲とお名前の変更が済んだことにする（このときは裏の処理が走らない）。
    let interrupted = false;
    drive.beforeOperation = async (operation, parentId) => {
      if (interrupted || operation !== 'createFolder' || parentId === drive.rootFolderId) return;
      interrupted = true;
      await testEnv.DB.batch([
        testEnv.DB.prepare("UPDATE child_coaches SET role = 'member' WHERE child_id = ? AND coach_id = ?").bind(child.id, owner.coachId),
        testEnv.DB.prepare("UPDATE child_coaches SET role = 'owner' WHERE child_id = ? AND coach_id = ?").bind(child.id, nextOwner.coachId),
        testEnv.DB.prepare("UPDATE children SET name = 'あさひな' WHERE id = ?").bind(child.id),
      ]);
    };

    const opened = await openedChild(owner, child.id);

    expect(interrupted).toBe(true);
    const nextOwnerFolder = coachFolderOf(drive, nextOwner);
    expect(nextOwnerFolder).toBeDefined();
    const folder = drive.items.get(idFromUrl(opened.url)!);
    expect(folder?.parents).toEqual([nextOwnerFolder!.id]);
    expect(folder?.name).toBe('CR12345_あさひなちゃん');
    expect(drive.live(coachFolderOf(drive, owner)!.id, 'folder')).toHaveLength(0);
  });

  it('自分のコーチフォルダを開くと、無ければ作って閲覧権限を付け、/me で使えるかを返す', async () => {
    const drive = new FakeDrive();
    const coach = await driveClient(drive);
    await onboard(coach, 'さとう');
    expect(meResponseSchema.parse(await (await request(coach, '/me')).json()).driveEnabled).toBe(true);

    const response = await request(coach, '/me/drive-folder', { method: 'POST' });
    expect(response.status).toBe(200);
    const { url } = coachDriveFolderResponseSchema.parse(await response.json());
    const coachFolder = coachFolderOf(drive, coach)!;
    expect(idFromUrl(url)).toBe(coachFolder.id);
    expect(coachFolder.name).toBe(`さとうコーチ（${coach.coachId}）`);
    expect(drive.shares).toEqual([{ id: coachFolder.id, email: coach.email }]);
    expect(meResponseSchema.parse(await (await request(coach, '/me')).json()).driveFolderUrl).toBe(url);

    drive.failOn.set('get', new GoogleDriveError('get', 503, 'backendError'));
    const busy = await request(coach, '/me/drive-folder', { method: 'POST' });
    expect(busy.status).toBe(500);
    expect(((await busy.json()) as { error: { message: string } }).error.message).toBe(DRIVE_BUSY_MESSAGE);

    const plain = await createTestClient();
    await onboard(plain);
    expect(meResponseSchema.parse(await (await request(plain, '/me')).json()).driveEnabled).toBe(false);
    expect((await request(plain, '/me/drive-folder', { method: 'POST' })).status).toBe(404);
  });
});
