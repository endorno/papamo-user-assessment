import {
  adminChildCoachRequestSchema,
  adminChildCreateRequestSchema,
  adminChildDetailResponseSchema,
  adminChildrenQuerySchema,
  adminChildrenResponseSchema,
  adminCoachesResponseSchema,
} from '@papamo/shared';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import type { AppContext, AppVariables, Env } from '../env';
import { continueAfterResponse } from '../http/after-response';
import { internalError, jsonError } from '../http/errors';
import {
  addMemberByAdmin,
  AdminServiceError,
  createChildByAdmin,
  getAdminChild,
  listAdminChildren,
  listAdminCoaches,
  removeMemberByAdmin,
  transferOwnerByAdmin,
} from '../services/admin';
import { syncChildFolder } from '../services/report-drive';

/**
 * 管理画面の API。管理者（メニュー構築サイトと同じ許可リスト）だけが使える。
 * 画面で出し分けるだけでなく、ここでも必ず確かめる。
 */
export const adminRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

const requireAdmin = createMiddleware<{ Bindings: Env; Variables: AppVariables }>(async (context, next) => {
  if (!context.get('isAdmin')) {
    return jsonError(context, 'forbidden', 'この画面は管理者だけが使えます。', 403);
  }
  await next();
});

adminRoutes.use('*', requireAdmin);

function serviceError(context: AppContext, caught: unknown, operation: string) {
  if (caught instanceof AdminServiceError) {
    return jsonError(context, caught.code, caught.message, caught.status);
  }
  return internalError(context, caught, operation, '処理できませんでした。少し待ってからもう一度お試しください。');
}

async function detailResponse(context: AppContext, childId: string) {
  return context.json(adminChildDetailResponseSchema.parse(await getAdminChild(context.env, childId)));
}

async function readCoachId(context: AppContext): Promise<string | null> {
  try {
    const parsed = adminChildCoachRequestSchema.safeParse(await context.req.json());
    return parsed.success ? parsed.data.coachId : null;
  } catch {
    return null;
  }
}

// 条件（検索・コーチ・在籍・状態・並び・ページ）は検索パラメータで受ける。不正な値は既定に戻す。
adminRoutes.get('/children', async (context) => {
  const query = adminChildrenQuerySchema.parse(context.req.query());
  try {
    return context.json(adminChildrenResponseSchema.parse(await listAdminChildren(context.env, query)));
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.list');
  }
});

// コーチは数百名なので全員を返し、絞り込みは画面で行う。
adminRoutes.get('/coaches', async (context) => {
  try {
    return context.json(adminCoachesResponseSchema.parse({ coaches: await listAdminCoaches(context.env) }));
  } catch (caught) {
    return serviceError(context, caught, 'admin.coaches.list');
  }
});

adminRoutes.get('/children/:id', async (context) => {
  try {
    return await detailResponse(context, context.req.param('id'));
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.get');
  }
});

// ほかのコーチをオーナーにして登録する。登録した管理者は担当に入らない（一覧のコーチ向けの登録は `POST /children`）。
adminRoutes.post('/children', async (context) => {
  let body: unknown;
  try {
    body = await context.req.json();
  } catch {
    return jsonError(context, 'validation', '入力内容を確認してください。', 400);
  }
  const parsed = adminChildCreateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(context, 'validation', 'オーナー・名前・会員番号・学年・入会月を確認してください。', 400);
  }
  let childId: string;
  try {
    childId = (await createChildByAdmin(context.env, context.get('coach').id, parsed.data)).id;
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.create');
  }
  // お子さまのフォルダは、ふつうの登録と同じく応答の後に作る（オーナーのコーチフォルダの下。失敗しても登録は成功）。
  const drive = context.get('drive')(context.env);
  if (drive) await continueAfterResponse(context, syncChildFolder(context.env, drive, childId, 'create'));
  try {
    return context.json(adminChildDetailResponseSchema.parse(await getAdminChild(context.env, childId)), 201);
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.get');
  }
});

// 担当（メンバー）に追加する。管理者が自分を追加して、入力やレポートを直すときにも使う。
adminRoutes.post('/children/:id/members', async (context) => {
  const childId = context.req.param('id');
  const coachId = await readCoachId(context);
  if (!coachId) return jsonError(context, 'validation', '追加するコーチを選んでください。', 400);
  try {
    await addMemberByAdmin(context.env, context.get('coach').id, childId, coachId);
    return await detailResponse(context, childId);
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.add_member');
  }
});

adminRoutes.post('/children/:id/owner', async (context) => {
  const childId = context.req.param('id');
  const coachId = await readCoachId(context);
  if (!coachId) return jsonError(context, 'validation', 'オーナーにするコーチを選んでください。', 400);
  try {
    await transferOwnerByAdmin(context.env, context.get('coach').id, childId, coachId);
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.transfer_owner');
  }
  // 共有コードでの移譲と同じく、Googleドライブのお子さまのフォルダも新しいオーナーのフォルダへ移す。
  // 応答の後に行い、失敗しても移譲は止めない（フォルダを開くリンクとPDFの保存でそろえ直す）。
  const drive = context.get('drive')(context.env);
  if (drive) await continueAfterResponse(context, syncChildFolder(context.env, drive, childId, 'move'));
  try {
    return await detailResponse(context, childId);
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.get');
  }
});

adminRoutes.delete('/children/:id/members/:coachId', async (context) => {
  const childId = context.req.param('id');
  try {
    await removeMemberByAdmin(context.env, context.get('coach').id, childId, context.req.param('coachId'));
    return await detailResponse(context, childId);
  } catch (caught) {
    return serviceError(context, caught, 'admin.children.remove_member');
  }
});
