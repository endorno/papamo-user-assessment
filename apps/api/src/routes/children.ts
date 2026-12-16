import {
  assessmentCreateRequestSchema,
  assessmentCreateResponseSchema,
  childCreateRequestSchema,
  childDetailResponseSchema,
  childDriveFolderResponseSchema,
  childImportRequestSchema,
  childImportResponseSchema,
  childPatchRequestSchema,
  childResponseSchema,
  childrenResponseSchema,
} from '@papamo/shared';
import { Hono } from 'hono';

import type { AppContext, AppVariables, Env } from '../env';
import { continueAfterResponse } from '../http/after-response';
import { internalError, jsonError } from '../http/errors';
import {
  assertCanTakeChild,
  childById,
  childHasReport,
  ChildLimitError,
  createChild,
  deleteChildBeforeFirstReport,
  getChildForCoach,
  importChild,
  listChildren,
  patchChild,
  removeMembership,
  requireMembership,
  setArchiveState,
} from '../services/children';
import { AssessmentServiceError, createAssessment } from '../services/assessments';
import { driveFailureKind, driveFailureMessage } from '../services/google-drive';
import { childFolderName, logDriveFailure, openChildFolder, syncChildFolder, trashChildFolder } from '../services/report-drive';

const REPORTED_CHILD_MESSAGE = '最初のレポートを作成したお子さまは削除できません。';
const OPEN_FOLDER_FAILED_MESSAGE = 'Googleドライブのフォルダを開けませんでした。少し待ってからもう一度お試しください。続くときは管理者に連絡してください。';

export const childrenRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

childrenRoutes.get('/', async (context) => {
  const archived = context.req.query('archived') === '1';
  const children = await listChildren(context.env, context.get('coach').id, archived);
  return context.json(childrenResponseSchema.parse({ children }));
});

childrenRoutes.post('/', async (context) => {
  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    return jsonError(context, 'validation', '入力内容を確認してください。', 400);
  }
  const parsed = childCreateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(context, 'validation', '名前・会員番号・学年・入会月を確認してください。', 400);
  }

  try {
    const child = await createChild(context.env, context.get('coach').id, parsed.data);
    // Googleドライブのお子さまのフォルダは登録した時点で作る（最初のレポートの前から開けるように）。
    // 数秒かかるため、登録の応答は待たせない。失敗しても最初のレポートを保存するときに作る。
    const drive = context.get('drive')(context.env);
    if (drive) await continueAfterResponse(context, syncChildFolder(context.env, drive, child.id, 'create'));
    return context.json(childResponseSchema.parse({ child }), 201);
  } catch (caught) {
    if (caught instanceof ChildLimitError) {
      return jsonError(context, 'conflict', caught.message, 409);
    }
    return internalError(context, caught, 'child.create', 'お子さまを登録できませんでした。');
  }
});

childrenRoutes.post('/import', async (context) => {
  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    return jsonError(context, 'validation', '共有コードを入力してください。', 400);
  }
  const parsed = childImportRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(context, 'validation', '共有コードを確認してください。', 400);
  }

  const result = await importChild(context.env, context.get('coach').id, parsed.data.code);
  if (result.kind === 'not_found') {
    return jsonError(context, 'not_found', '共有コードに一致するお子さまが見つかりません。', 404);
  }
  if (result.kind === 'conflict') {
    return jsonError(context, 'conflict', 'そのお子さまはすでに一覧にあります。', 409);
  }
  if (result.kind === 'limit') {
    return jsonError(context, 'conflict', new ChildLimitError().message, 409);
  }
  // Googleドライブのお子さまのフォルダも、新しいオーナーのフォルダへ移す（新しいオーナーが Drive で開けるように）。
  // 数秒かかるため応答の後に行う。失敗しても、フォルダを開くリンクとPDFの保存でそろえ直す。
  const drive = context.get('drive')(context.env);
  if (result.kind === 'owner' && drive) {
    await continueAfterResponse(context, syncChildFolder(context.env, drive, result.childId, 'move'));
  }
  const child = await getChildForCoach(context.env, result.childId, context.get('coach').id);
  if (!child) {
    return jsonError(context, 'internal', '取り込み結果を読み込めませんでした。', 500);
  }
  return context.json(childImportResponseSchema.parse({ child, ownershipTransferred: result.kind === 'owner' }));
});

childrenRoutes.post('/:childId/assessments', async (context) => {
  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    return jsonError(context, 'validation', '入力内容を確認してください。', 400);
  }
  const parsed = assessmentCreateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(context, 'validation', '開放する種目の設定を確認してください。', 400);
  }
  try {
    const assessment = await createAssessment(
      context.env,
      context.req.param('childId'),
      context.get('coach').id,
      parsed.data.unlockExt,
    );
    return context.json(assessmentCreateResponseSchema.parse({ assessment }), 201);
  } catch (caught) {
    if (caught instanceof AssessmentServiceError) {
      return jsonError(context, caught.code, caught.message, caught.status);
    }
    return internalError(context, caught, 'assessment.create', 'アセスメントを作成できませんでした。');
  }
});

childrenRoutes.get('/:id', async (context) => {
  const childId = context.req.param('id');
  if (!(await childById(context.env, childId))) {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  if (!(await requireMembership(context.env, childId, context.get('coach').id))) {
    return jsonError(context, 'forbidden', 'このお子さまを閲覧する権限がありません。', 403);
  }
  const child = await getChildForCoach(context.env, childId, context.get('coach').id);
  if (!child) return jsonError(context, 'internal', 'お子さまを読み込めませんでした。', 500);
  return context.json(childDetailResponseSchema.parse({ child }));
});

childrenRoutes.patch('/:id', async (context) => {
  const childId = context.req.param('id');
  const current = await childById(context.env, childId);
  if (!current) {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  const membership = await requireMembership(context.env, childId, context.get('coach').id);
  if (!membership) {
    return jsonError(context, 'forbidden', 'このお子さまを編集する権限がありません。', 403);
  }
  if (current.archivedAt) {
    return jsonError(context, 'conflict', 'アーカイブ中のお子さまは編集できません。', 409);
  }

  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    return jsonError(context, 'validation', '入力内容を確認してください。', 400);
  }
  const parsed = childPatchRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(context, 'validation', '入力内容を確認してください。', 400);
  }
  await patchChild(context.env, childId, parsed.data);
  // フォルダ名（会員番号_お名前敬称）が変わるときは、Googleドライブのフォルダ名もその場で合わせる。
  // 仮の会員番号で登録して後から直すことが多く、最初のレポートまで仮の名前のフォルダを残さないため。
  const drive = context.get('drive')(context.env);
  const renamed = childFolderName(current) !== childFolderName({
    memberNumber: parsed.data.memberNumber ?? current.memberNumber,
    name: parsed.data.name ?? current.name,
    honorific: parsed.data.honorific ?? current.honorific,
  });
  if (drive && renamed) await continueAfterResponse(context, syncChildFolder(context.env, drive, childId, 'rename'));
  const serialized = await getChildForCoach(context.env, childId, context.get('coach').id);
  if (!serialized) {
    return jsonError(context, 'internal', '更新結果を読み込めませんでした。', 500);
  }
  return context.json(childDetailResponseSchema.parse({ child: serialized }));
});

childrenRoutes.delete('/:id/membership', async (context) => {
  const result = await removeMembership(
    context.env,
    context.req.param('id'),
    context.get('coach').id,
  );
  if (result === 'not_found') {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  if (result === 'forbidden') {
    return jsonError(context, 'forbidden', 'このお子さまを操作する権限がありません。', 403);
  }
  if (result === 'owner') {
    return jsonError(context, 'forbidden', 'オーナーは一覧から削除できません。', 403);
  }
  if (result === 'archived') {
    return jsonError(context, 'conflict', 'アーカイブ中のお子さまは一覧から外せません。', 409);
  }
  return context.body(null, 204);
});

childrenRoutes.delete('/:id', async (context) => {
  const childId = context.req.param('id');
  const child = await childById(context.env, childId);
  if (!child) {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  const membership = await requireMembership(context.env, childId, context.get('coach').id);
  if (!membership) {
    return jsonError(context, 'forbidden', 'このお子さまを操作する権限がありません。', 403);
  }
  if (membership !== 'owner') {
    return jsonError(context, 'forbidden', 'お子さまの削除はオーナーのみ行えます。', 403);
  }
  if (await childHasReport(context.env, childId)) {
    return jsonError(context, 'conflict', REPORTED_CHILD_MESSAGE, 409);
  }
  // 登録時に作ったGoogleドライブのフォルダも、先にゴミ箱へ移す。削除した後では記録が無くなり、だれも片付けられない
  // 空のフォルダが残るため、移せなかったら削除を止めて、もう一度押してもらう。
  const drive = context.get('drive')(context.env);
  if (drive && child.driveFolderId) {
    try {
      await trashChildFolder(drive, child.driveFolderId);
    } catch (caught) {
      logDriveFailure('trash_child_folder', { childId, folderId: child.driveFolderId }, caught);
      const next = driveFailureKind(caught) === 'setup'
        ? '管理者に共有ドライブの設定を確認してもらってください。'
        : '少し待ってからもう一度お試しください。';
      return jsonError(context, 'internal', `Googleドライブのフォルダをゴミ箱へ移せなかったため、削除を中止しました。${next}`, 500);
    }
  }
  // 確かめてから削除するまでの間にレポートが作られた場合も、ここで止まる（ゴミ箱へ移したフォルダは、次に開いたときに作り直す）。
  if (!(await deleteChildBeforeFirstReport(context.env, childId))) {
    return jsonError(context, 'conflict', REPORTED_CHILD_MESSAGE, 409);
  }
  return context.body(null, 204);
});

/**
 * Googleドライブのお子さまのフォルダを開く。リンクを押すたびにフォルダをそろえて（無ければ作り、名前・場所を直し、
 * 消されていれば作り直して）から URL を返す。裏の処理が失敗していても、コーチがここから開けば直る。
 * 担当していない管理者も開ける（お子さまの記録は書き換えず、Drive のフォルダをそろえるだけのため）。
 */
childrenRoutes.post('/:id/drive-folder', async (context) => {
  const drive = context.get('drive')(context.env);
  if (!drive) {
    return jsonError(context, 'not_found', 'Googleドライブへの保存は設定されていません。', 404);
  }
  const childId = context.req.param('id');
  if (!(await childById(context.env, childId))) {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  const membership = await requireMembership(context.env, childId, context.get('coach').id);
  if (!membership && !context.get('isAdmin')) {
    return jsonError(context, 'forbidden', 'このお子さまのフォルダを開く権限がありません。', 403);
  }
  try {
    const opened = await openChildFolder(context.env, drive, childId, { byOwner: membership === 'owner' });
    return context.json(childDriveFolderResponseSchema.parse(opened));
  } catch (caught) {
    if (caught instanceof AssessmentServiceError) {
      return jsonError(context, caught.code, caught.message, caught.status);
    }
    logDriveFailure('open_child_folder', { childId }, caught);
    return jsonError(context, 'internal', driveFailureMessage(caught, OPEN_FOLDER_FAILED_MESSAGE), 500);
  }
});

async function archive(context: AppContext, archived: boolean) {
  // AppContext はパス未確定のため param が optional になる。
  const childId = context.req.param('id');
  if (!childId || !(await childById(context.env, childId))) {
    return jsonError(context, 'not_found', 'お子さまが見つかりません。', 404);
  }
  const membership = await requireMembership(context.env, childId, context.get('coach').id);
  if (!membership) {
    return jsonError(context, 'forbidden', 'このお子さまを操作する権限がありません。', 403);
  }
  if (membership !== 'owner') {
    return jsonError(context, 'forbidden', 'この操作はオーナーのみ行えます。', 403);
  }
  if (!archived) {
    try {
      await assertCanTakeChild(context.env, context.get('coach').id);
    } catch (caught) {
      if (caught instanceof ChildLimitError) return jsonError(context, 'conflict', caught.message, 409);
      throw caught;
    }
  }
  await setArchiveState(context.env, childId, archived);
  const child = await getChildForCoach(context.env, childId, context.get('coach').id);
  if (!child) {
    return jsonError(context, 'internal', '更新結果を読み込めませんでした。', 500);
  }
  return context.json(childDetailResponseSchema.parse({ child }));
}

childrenRoutes.post('/:id/archive', (context) => archive(context, true));
childrenRoutes.post('/:id/unarchive', (context) => archive(context, false));
