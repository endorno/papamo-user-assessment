import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import {
  formatCoachName,
  honorificLabel,
  reportFileTitle,
  type ChildPatchRequest,
  type Honorific,
  type ReportAudience,
  type ReportDrive,
} from '@papamo/shared';

import { dbFor } from '../db/client';
import { assessments, childCoaches, children, coaches, reports } from '../db/schema';
import { describeError } from '../http/errors';
import type { Env } from '../env';
import { AssessmentServiceError } from './assessments';
import { requireMembership } from './children';
import { driveFileUrl, driveFolderUrl, GoogleDriveError, type DriveConnection, type DriveItem } from './google-drive';

/*
 * レポートPDFを Googleドライブ（共有ドライブ）に保存する。
 *   保存先のフォルダ / {コーチ名}（メール） / {会員番号}_{子ども名} / {会員番号}_のびしろ発見レポート_…_第N回.pdf（保護者向け・コーチ用）
 * お子さまのフォルダはオーナーのコーチフォルダの下に置き、登録したときに作る（syncChildFolder）。オーナーが移ったら移動し、
 * 名前を直したら合わせ（どれも応答の後に裏で行い、失敗は記録だけ）、最初のレポートの前に削除するときは先にゴミ箱へ移す。
 * 裏の処理が失敗しても、コーチがフォルダのリンクを開いたとき（openChildFolder）とPDFを保存するときに、同じそろえ直し
 * （ensureChildFolder）がかかって直る。登録時に作れなかった（それ以前に登録した）お子さまも、そこで作る。
 * 会員番号を入れる前の名前（{子ども名}_{短縮ID}）のフォルダは名前を変えずに残し、次の保存から新しいフォルダを作った
 * （マイグレーション 0009 で記録を外した）。そこに残ったPDFは上書きせず、新しいフォルダに作り直す（saveReportPdfs）。
 * コーチには自分のフォルダの閲覧権限だけをアプリが付ける。SV・代行のコーチへの共有は Drive 上で手動で行う。
 */

type ChildRow = typeof children.$inferSelect;
type CoachRow = typeof coaches.$inferSelect;

/**
 * 表示名が同じコーチがいても見分けられるよう、メールアドレスの @ より前を添える。
 * フォルダ名は共有された人に見えるため、ドメインまでは出さない（lesson-admin と同じ扱い。ドメイン違いで重なることは許容する）。
 * 表示名を登録する前に作ることはない（オンボーディングを済ませないとレポートを作れない）が、念のため「コーチ」だけでも作れるようにする。
 */
export function coachFolderName(coach: Pick<CoachRow, 'displayName' | 'email'>) {
  const [localPart = coach.email] = coach.email.split('@');
  return `${formatCoachName(coach.displayName ?? '')}（${localPart}）`;
}

/** 他の台帳と突き合わせやすいよう会員番号を先頭に置く。会員番号やお名前を直したら、次の保存で名前を合わせる。 */
export function childFolderName(child: Pick<ChildRow, 'memberNumber' | 'name' | 'honorific'>) {
  return `${child.memberNumber}_${child.name}${honorificLabel(child.honorific as Honorific)}`;
}

/** 登録情報の変更で、フォルダ名（会員番号・お名前・敬称）が変わるか。 */
export function isChildFolderRenamed(current: ChildRow, patch: ChildPatchRequest) {
  return childFolderName(current) !== childFolderName({
    memberNumber: patch.memberNumber ?? current.memberNumber,
    name: patch.name ?? current.name,
    honorific: patch.honorific ?? current.honorific,
  });
}

function sameValue(column: SQLiteColumn, value: string | null): SQL {
  return value === null ? isNull(column) : eq(column, value);
}

function changed(result: { meta: { changes?: number } }) {
  return (result.meta.changes ?? 0) > 0;
}

/**
 * 作ったフォルダ・ファイルの ID を記録する。記録は「まだ前の値のままなら」に限り、同時に保存した別のリクエストが
 * 先に記録していたら、こちらで作った方はゴミ箱へ移して先の方を使う（フォルダやファイルが二重にできないようにする）。
 */
async function adopt(
  drive: DriveConnection,
  createdId: string,
  record: () => Promise<boolean>,
  current: () => Promise<string | null>,
): Promise<string> {
  if (await record()) return createdId;
  await drive.client.trash(createdId);
  const winner = await current();
  if (!winner) throw new Error('Googleドライブの保存先を記録できませんでした。');
  return winner;
}

/** Drive の失敗を、個人情報を含めずに記録する（ID と操作の名前だけ）。 */
export function logDriveFailure(operation: string, ids: Record<string, string>, caught: unknown) {
  console.error(JSON.stringify({ event: 'google_drive_failed', operation, ...ids, error: describeError(caught) }));
}

/**
 * 名前の変更・移動を送る。同じ変更を同時に送った別の処理（裏の移動と、フォルダを開くリンクなど）が先に済ませていると、
 * Drive がエラーを返すことがある（もう外れた親フォルダを外そうとする、など）。失敗したら読み直し、もう目的の状態に
 * なっていれば成功とみなす。
 */
async function updateOrConfirm(
  drive: DriveConnection,
  id: string,
  changes: Parameters<DriveConnection['client']['update']>[1],
  done: (item: DriveItem) => boolean,
) {
  try {
    await drive.client.update(id, changes);
  } catch (caught) {
    if (!(caught instanceof GoogleDriveError)) throw caught;
    const current = await drive.client.get(id);
    if (current && !current.trashed && done(current)) return;
    throw caught;
  }
}

interface FolderOptions {
  /**
   * コーチフォルダの共有（閲覧権限）に失敗したら止めるか。PDFの保存や裏の処理では止めずに次の機会に付け直すが、
   * 本人がフォルダを開こうとしたときは、開けないフォルダへ案内しないよう失敗として返す。
   */
  requireShare?: boolean;
}

async function ensureCoachFolder(env: Env, drive: DriveConnection, coach: CoachRow, { requireShare = false }: FolderOptions = {}): Promise<string> {
  const db = dbFor(env);
  const name = coachFolderName(coach);
  const current = coach.driveFolderId ? await drive.client.get(coach.driveFolderId) : null;
  let folderId: string;
  if (current && !current.trashed) {
    folderId = current.id;
    if (current.name !== name) await updateOrConfirm(drive, folderId, { name }, (item) => item.name === name);
  } else {
    // 管理者が Drive 上でゴミ箱へ移した場合も、作り直して保存を続ける。
    const created = await drive.client.createFolder(name, drive.rootFolderId);
    folderId = await adopt(
      drive,
      created,
      async () => changed(await db.update(coaches)
        .set({ driveFolderId: created, driveSharedEmail: null })
        .where(and(eq(coaches.id, coach.id), sameValue(coaches.driveFolderId, coach.driveFolderId)))
        .run()),
      async () => (await db.select({ id: coaches.driveFolderId }).from(coaches).where(eq(coaches.id, coach.id)).get())?.id ?? null,
    );
  }

  // 付け直しが要るのは、フォルダを作ったときとログインのメールアドレスが変わったとき。
  if (folderId !== coach.driveFolderId || coach.driveSharedEmail !== coach.email) {
    try {
      await drive.client.shareAsReader(folderId, coach.email);
      await db.update(coaches)
        .set({ driveSharedEmail: coach.email })
        .where(and(eq(coaches.id, coach.id), eq(coaches.driveFolderId, folderId)))
        .run();
    } catch (caught) {
      // 共有できなくてもPDFの保存は続ける（管理者は Drive 上で開ける）。記録しないので次の機会に付け直す。
      if (requireShare || !(caught instanceof GoogleDriveError)) throw caught;
      logDriveFailure('share_coach_folder', { coachId: coach.id }, caught);
    }
  }
  return folderId;
}

async function ownerOf(env: Env, childId: string): Promise<CoachRow> {
  const owner = await dbFor(env)
    .select({ coach: coaches })
    .from(childCoaches)
    .innerJoin(coaches, eq(coaches.id, childCoaches.coachId))
    .where(and(eq(childCoaches.childId, childId), eq(childCoaches.role, 'owner')))
    .get();
  if (!owner) throw new Error(`オーナーのコーチが見つかりません: ${childId}`);
  return owner.coach;
}

/** お子さまのフォルダのあるべき姿（DB が正）。お子さまが削除されていれば null。 */
async function childFolderTarget(env: Env, childId: string) {
  const child = await dbFor(env).select().from(children).where(eq(children.id, childId)).get();
  if (!child) return null;
  return { child, owner: await ownerOf(env, childId), name: childFolderName(child) };
}

type ChildFolderTarget = NonNullable<Awaited<ReturnType<typeof childFolderTarget>>>;

/**
 * 1回分のそろえ。recreated は、記録していたフォルダが消されていて作り直したとき（中のPDFは新しいフォルダに無い）。
 * 初めて作ったとき（記録が無かった）は recreated にしない。
 */
async function alignChildFolder(
  env: Env,
  drive: DriveConnection,
  { child, owner, name }: ChildFolderTarget,
  options: FolderOptions,
): Promise<{ folderId: string; recreated: boolean }> {
  const db = dbFor(env);
  const ownerFolderId = await ensureCoachFolder(env, drive, owner, options);
  const current = child.driveFolderId ? await drive.client.get(child.driveFolderId) : null;
  if (current && !current.trashed) {
    const moved = !current.parents.includes(ownerFolderId);
    if (current.name !== name || moved) {
      await updateOrConfirm(drive, current.id, {
        ...(current.name === name ? {} : { name }),
        ...(moved ? { moveTo: ownerFolderId, moveFrom: current.parents } : {}),
      }, (item) => item.name === name && item.parents.includes(ownerFolderId));
    }
    return { folderId: current.id, recreated: false };
  }

  const created = await drive.client.createFolder(name, ownerFolderId);
  const folderId = await adopt(
    drive,
    created,
    async () => changed(await db.update(children)
      .set({ driveFolderId: created })
      .where(and(eq(children.id, child.id), sameValue(children.driveFolderId, child.driveFolderId)))
      .run()),
    async () => (await db.select({ id: children.driveFolderId }).from(children).where(eq(children.id, child.id)).get())?.id ?? null,
  );
  const recreated = folderId === created && child.driveFolderId !== null;
  if (recreated) {
    // 前のフォルダが消されていた。そこにあったPDFを指したままにせず、ほかの回も次に開いたときに保存し直す。
    await db.update(reports)
      .set({ driveParentFileId: null, driveCoachFileId: null, driveSavedAt: null, driveReportUpdatedAt: null })
      .where(inArray(
        reports.assessmentId,
        db.select({ id: assessments.id }).from(assessments).where(eq(assessments.childId, child.id)),
      ))
      .run();
  }
  return { folderId, recreated };
}

// そろえている間に移譲や名前の変更が重なったときに、そろえ直す回数の上限（ふつうは1回で済む）。
const MAX_ALIGN_ROUNDS = 3;

/**
 * お子さまのフォルダを、いまのオーナーのコーチフォルダの下・いまの名前にそろえる（無い・ゴミ箱なら作る）。
 * ロックは持たないので、同時に動いた処理が古いオーナー・名前を読んだまま書くことがある。そこで、そろえた後に DB を
 * 読み直し、オーナー・名前・フォルダの記録が変わっていたらもう一度そろえる。最後に動いた処理が DB の内容で
 * 確かめ直すので、どの順に重なっても DB のとおりに落ち着く。
 */
export async function ensureChildFolder(
  env: Env,
  drive: DriveConnection,
  childId: string,
  options: FolderOptions = {},
): Promise<{ folderId: string; recreated: boolean }> {
  let recreated = false;
  for (let round = 1; ; round += 1) {
    const target = await childFolderTarget(env, childId);
    if (!target) throw new AssessmentServiceError('not_found', 'お子さまが見つかりません。');
    const result = await alignChildFolder(env, drive, target, options);
    recreated ||= result.recreated;
    const after = await childFolderTarget(env, childId);
    if (!after) throw new AssessmentServiceError('not_found', 'お子さまが見つかりません。');
    const settled = after.owner.id === target.owner.id
      && after.name === target.name
      && after.child.driveFolderId === result.folderId;
    if (settled || round >= MAX_ALIGN_ROUNDS) return { folderId: result.folderId, recreated };
  }
}

/**
 * 登録・登録情報の変更・オーナー移譲のあと、応答を返してから裏でフォルダをそろえる。
 *   create：登録のあと。フォルダを作る（オーナーのコーチフォルダが無ければそれも作って共有する）。
 *   rename：お名前・敬称・会員番号を直したあと。move：オーナーが移ったあと。
 * rename・move では、まだフォルダの無いお子さま（登録時に作るようにする前に登録したお子さま）には作らない。
 * 失敗は記録だけで画面には出さない。コーチがフォルダを開くとき（openChildFolder）とPDFを保存するときに、
 * 同じそろえ直しが必ずかかるため。
 */
export async function syncChildFolder(env: Env, drive: DriveConnection, childId: string, reason: 'create' | 'rename' | 'move') {
  try {
    if (reason !== 'create') {
      const child = await dbFor(env).select({ driveFolderId: children.driveFolderId }).from(children).where(eq(children.id, childId)).get();
      if (!child?.driveFolderId) return;
    }
    await ensureChildFolder(env, drive, childId);
  } catch (caught) {
    // 作っている間にお子さまが削除された（作ったフォルダは adopt がゴミ箱へ移している）なら、失敗ではない。
    const stillExists = await dbFor(env).select({ id: children.id }).from(children).where(eq(children.id, childId)).get()
      .then(Boolean, () => true);
    if (!stillExists) return;
    logDriveFailure(`${reason}_child_folder`, { childId }, caught);
  }
}

/**
 * コーチがお子さまのフォルダのリンクを開いたとき。その場でそろえてから URL を返す（裏の処理が失敗していても、ここで直る）。
 * 開くのがオーナーなら、自分のコーチフォルダの共有まで済ませる（メンバーは共有されていないので関係ない）。
 * 失敗は呼び出し側で画面に出す。
 */
export async function openChildFolder(env: Env, drive: DriveConnection, childId: string, { byOwner }: { byOwner: boolean }) {
  const { folderId, recreated } = await ensureChildFolder(env, drive, childId, { requireShare: byOwner });
  return { url: driveFolderUrl(folderId), recreated };
}

/** コーチが自分のコーチフォルダのリンクを開いたとき。無ければ作り、閲覧権限を付けてから URL を返す。 */
export async function openCoachFolder(env: Env, drive: DriveConnection, coachId: string) {
  const coach = await dbFor(env).select().from(coaches).where(eq(coaches.id, coachId)).get();
  if (!coach) throw new AssessmentServiceError('not_found', 'コーチが見つかりません。');
  const folderId = await ensureCoachFolder(env, drive, coach, { requireShare: true });
  return { url: driveFolderUrl(folderId) };
}

/**
 * お子さまを削除する前に、そのフォルダをゴミ箱へ移す。削除した後では記録が無くなって片付けられなくなるため、
 * 先に移し、失敗したら呼び出し側で削除を止める。もう無い・ゴミ箱にあるなら何もしない。
 * 削除できるのは最初のレポートの前だけなので、アプリが保存したPDFは無い（手で入れたファイルは一緒に移る。
 * 共有ドライブのゴミ箱から30日は戻せる）。
 */
export async function trashChildFolder(drive: DriveConnection, folderId: string) {
  const current = await drive.client.get(folderId);
  if (!current || current.trashed) return;
  await drive.client.trash(folderId);
}

type ReportDriveRow = Pick<
  typeof reports.$inferSelect,
  'updatedAt' | 'driveParentFileId' | 'driveCoachFileId' | 'driveSavedAt' | 'driveReportUpdatedAt'
>;

export function reportDriveStatus(report: ReportDriveRow, childFolderId: string | null): ReportDrive {
  return {
    folderUrl: childFolderId ? driveFolderUrl(childFolderId) : null,
    parentFileUrl: report.driveParentFileId ? driveFileUrl(report.driveParentFileId) : null,
    coachFileUrl: report.driveCoachFileId ? driveFileUrl(report.driveCoachFileId) : null,
    savedAt: report.driveSavedAt,
    upToDate: report.driveReportUpdatedAt === report.updatedAt,
  };
}

type ReportRow = NonNullable<Awaited<ReturnType<typeof reportRow>>>;

/** 保護者向け・コーチ向けのPDFの名前（拡張子なし）。ダウンロードと同じ名前にする。 */
function reportFileTitles(row: Pick<ReportRow, 'child' | 'assessment'>): Record<ReportAudience, string> {
  const child = { memberNumber: row.child.memberNumber, childName: row.child.name, honorific: row.child.honorific as Honorific, seqNo: row.assessment.seqNo };
  return { parent: reportFileTitle(child, 'parent'), coach: reportFileTitle(child, 'coach') };
}

async function reportRow(env: Env, assessmentId: string) {
  return dbFor(env)
    .select({ report: reports, assessment: assessments, child: children })
    .from(reports)
    .innerJoin(assessments, eq(assessments.id, reports.assessmentId))
    .innerJoin(children, eq(children.id, assessments.childId))
    .where(eq(reports.assessmentId, assessmentId))
    .get();
}

/** レポート応答に載せる Drive の状態。レポートが無ければ null。 */
export async function reportDriveStatusOf(env: Env, assessmentId: string): Promise<ReportDrive | null> {
  const row = await reportRow(env, assessmentId);
  return row ? reportDriveStatus(row.report, row.child.driveFolderId) : null;
}

const REPORT_UPDATED_MESSAGE = 'レポートが更新されたため、保存を取りやめました。画面を読み込み直してください。';

/**
 * 保存してよいレポートかを確かめる。担当していない子どものレポートは保存させない（存在と membership はレポート取得と同じ扱い）。
 * 画面に表示した版（generatedAt）が古ければ、新しい版を古い紙面で上書きしないよう 409 にする。
 * 保存してよければ、PDFの文書名に使う名前を返す。
 */
export async function assertReportSavable(env: Env, assessmentId: string, coachId: string, generatedAt: string): Promise<Record<ReportAudience, string>> {
  const assessment = await dbFor(env).select({ childId: assessments.childId }).from(assessments).where(eq(assessments.id, assessmentId)).get();
  if (!assessment) throw new AssessmentServiceError('not_found', 'アセスメントが見つかりません。');
  if (!(await requireMembership(env, assessment.childId, coachId))) {
    throw new AssessmentServiceError('forbidden', 'このレポートを閲覧する権限がありません。');
  }
  const row = await reportRow(env, assessmentId);
  if (!row) throw new AssessmentServiceError('not_found', 'レポートが見つかりません。');
  if (row.report.updatedAt !== generatedAt) throw new AssessmentServiceError('conflict', REPORT_UPDATED_MESSAGE);
  return reportFileTitles(row);
}

const FILE_COLUMNS = {
  parent: reports.driveParentFileId,
  coach: reports.driveCoachFileId,
} as const;

function fileIdUpdate(audience: ReportAudience, fileId: string) {
  return audience === 'parent' ? { driveParentFileId: fileId } : { driveCoachFileId: fileId };
}

async function savedFileIds(env: Env, reportId: string): Promise<Record<ReportAudience, string | null>> {
  const current = await dbFor(env)
    .select({ parent: reports.driveParentFileId, coach: reports.driveCoachFileId })
    .from(reports)
    .where(eq(reports.id, reportId))
    .get();
  return { parent: current?.parent ?? null, coach: current?.coach ?? null };
}

/**
 * 上書きしてよいファイルか。お子さまのフォルダの外にあるもの（会員番号を入れる前のフォルダに残したPDF、Drive 上で
 * 別の場所へ移されたPDF）と見つからないものは上書きせず、いまのフォルダに作り直す。
 * フォルダの中でゴミ箱に移されたものは、replacePdf がゴミ箱から戻す。
 */
async function replaceableIn(drive: DriveConnection, fileId: string, folderId: string): Promise<boolean> {
  const file = await drive.client.get(fileId);
  return file !== null && file.parents.includes(folderId);
}

/**
 * 保護者向けとコーチ向けのPDFを、お子さまのフォルダに保存する。2回目以降は同じファイルを上書きしてリンクを変えない
 * （Drive の版の履歴に前の版が残る）。保存した版（generatedAt）を記録し、レポートが更新されたら保存し直せるようにする。
 * onUploadStart はフォルダをそろえた後、各ファイルを送り始めるときに呼ぶ（所要時間をフォルダ確認と送信に分けて記録するため）。
 */
export async function saveReportPdfs(
  env: Env,
  drive: DriveConnection,
  input: { assessmentId: string; generatedAt: string; pdfs: Record<ReportAudience, Uint8Array<ArrayBuffer>> },
  onUploadStart?: (audience: ReportAudience) => void,
): Promise<ReportDrive> {
  const db = dbFor(env);
  const row = await reportRow(env, input.assessmentId);
  if (!row) throw new AssessmentServiceError('not_found', 'レポートが見つかりません。');
  // PDFを作っている間に別のコーチがレポートを更新していたら、古い紙面で上書きしない。
  if (row.report.updatedAt !== input.generatedAt) throw new AssessmentServiceError('conflict', REPORT_UPDATED_MESSAGE);

  const { folderId } = await ensureChildFolder(env, drive, row.child.id);
  // フォルダを作り直したときは記録が消されているため、そろえた後の記録を読む。
  const fileIds = await savedFileIds(env, row.report.id);
  const titles = reportFileTitles(row);
  for (const audience of ['parent', 'coach'] as const) {
    const name = `${titles[audience]}.pdf`;
    const pdf = input.pdfs[audience];
    const existingId = fileIds[audience];
    onUploadStart?.(audience);
    if (existingId && await replaceableIn(drive, existingId, folderId) && await drive.client.replacePdf(existingId, name, pdf)) continue;

    const created = await drive.client.createPdf(name, folderId, pdf);
    fileIds[audience] = await adopt(
      drive,
      created,
      async () => changed(await db.update(reports)
        .set(fileIdUpdate(audience, created))
        .where(and(eq(reports.id, row.report.id), sameValue(FILE_COLUMNS[audience], existingId)))
        .run()),
      async () => (await savedFileIds(env, row.report.id))[audience],
    );
  }

  const savedAt = new Date().toISOString();
  await db.update(reports)
    .set({ driveSavedAt: savedAt, driveReportUpdatedAt: input.generatedAt })
    .where(eq(reports.id, row.report.id))
    .run();
  return reportDriveStatus({
    updatedAt: row.report.updatedAt,
    driveParentFileId: fileIds.parent,
    driveCoachFileId: fileIds.coach,
    driveSavedAt: savedAt,
    driveReportUpdatedAt: input.generatedAt,
  }, folderId);
}
