import {
  CHILD_BULK_IMPORT_MAX_ROWS,
  childBulkImportRequestSchema,
  childBulkImportResponseSchema,
  COACH_BULK_IMPORT_MAX_ROWS,
  coachBulkImportRequestSchema,
  coachBulkImportResponseSchema,
  DRIVE_FOLDER_BACKFILL_DEFAULT_LIMIT,
  driveFolderBackfillRequestSchema,
  driveFolderBackfillResponseSchema,
  driveFolderBackfillStatusResponseSchema,
} from '@papamo/shared';
import { Hono } from 'hono';

import type { AppContext, AppVariables, Env } from '../env';
import { internalError, jsonError } from '../http/errors';
import { bearerToken } from '../middleware/auth';
import { runAnalyticsExport } from '../services/analytics-sheet';
import { BulkImportError, importChildren, importCoaches } from '../services/bulk-import';
import { backfillChildFolders, countChildrenWithoutFolder } from '../services/drive-folder-backfill';
import type { DriveConnector } from '../services/google-drive';

/**
 * 保守用API。開発者が手元のスクリプトから呼ぶ（コーチの画面からは使わない。docs/google-drive.md・docs/bulk-import.md）。
 * コーチのログインではなく、Secret の MAINTENANCE_TOKEN で守る。Drive はサービスアカウントで書くので、
 * 呼び出し元がコーチである必要がない。使い終わったら Secret を消して閉じる。
 */

// 推測されにくい長さ（`openssl rand -base64 32` で44文字）に満たない値は、入れ間違いとみなして閉じたままにする。
const MIN_TOKEN_LENGTH = 32;

// timingSafeEqual は長さが同じでないと比べられないので、ハッシュにそろえてから比べる（長さも漏らさない）。
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [givenHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(givenHash, expectedHash);
}

function driveNotConfigured(context: AppContext) {
  return jsonError(context, 'not_found', 'Googleドライブへの保存は設定されていません。', 404);
}

const NOT_JSON = Symbol('not json');

async function jsonBody(context: AppContext): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    return NOT_JSON;
  }
}

function notJson(context: AppContext) {
  return jsonError(context, 'validation', 'リクエストの本文を JSON で送ってください。', 400);
}

/** 一括登録の結果の人数だけを記録する（名前・メールアドレス・お子さまの ID は出さない）。 */
function logBulkImport(target: 'coaches' | 'children', dryRun: boolean, statuses: string[]) {
  const counts = Object.fromEntries([...new Set(statuses)].map((status) => [status, statuses.filter((item) => item === status).length]));
  console.log(JSON.stringify({ event: 'bulk_import', target, dryRun, rows: statuses.length, ...counts }));
}

export function maintenanceRoutes(drive: DriveConnector) {
  const routes = new Hono<{
    Bindings: Env;
    Variables: AppVariables;
  }>();

  routes.use('*', async (context, next) => {
    const expected = context.env.MAINTENANCE_TOKEN ?? '';
    if (expected.length < MIN_TOKEN_LENGTH) {
      return jsonError(context, 'not_found', '指定された API は見つかりません。', 404);
    }
    const token = bearerToken(context.req.header('Authorization'));
    if (!token || !(await sameSecret(token, expected))) {
      return jsonError(context, 'unauthorized', '保守用のトークンが違います。', 401);
    }
    await next();
  });

  routes.get('/drive-folders', async (context) => {
    if (!drive(context.env)) return driveNotConfigured(context);
    try {
      const missing = await countChildrenWithoutFolder(context.env);
      return context.json(driveFolderBackfillStatusResponseSchema.parse({ missing }));
    } catch (caught) {
      return internalError(context, caught, 'maintenance.drive_folders.status', 'フォルダの無いお子さまを数えられませんでした。');
    }
  });

  routes.post('/drive-folders', async (context) => {
    const body = await jsonBody(context);
    if (body === NOT_JSON) return notJson(context);
    const parsed = driveFolderBackfillRequestSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(context, 'validation', 'after と limit を確認してください。', 400);
    }

    const connection = drive(context.env);
    if (!connection) return driveNotConfigured(context);
    try {
      const result = await backfillChildFolders(context.env, connection, {
        after: parsed.data.after ?? null,
        limit: parsed.data.limit ?? DRIVE_FOLDER_BACKFILL_DEFAULT_LIMIT,
      });
      return context.json(driveFolderBackfillResponseSchema.parse(result));
    } catch (caught) {
      return internalError(context, caught, 'maintenance.drive_folders.backfill', 'フォルダをまとめて作れませんでした。');
    }
  });

  // 集計用シートへの書き出しを、夜の定期実行を待たずに行う（初回の設定の確認と、失敗したときのやり直し。docs/analytics-sheet.md）。
  routes.post('/analytics-sheet', async (context) => {
    try {
      const result = await runAnalyticsExport(context.env);
      if (!result) return jsonError(context, 'not_found', '集計用のスプレッドシートは設定されていません。', 404);
      return context.json(result);
    } catch (caught) {
      return internalError(context, caught, 'maintenance.analytics_sheet', '集計用のスプレッドシートへ書き出せませんでした。');
    }
  });

  // サービス開始時の一括登録（docs/bulk-import.md）。コーチを先に、お子さまを後に取り込む（オーナーにするコーチが要るため）。
  routes.post('/coaches', async (context) => {
    const body = await jsonBody(context);
    if (body === NOT_JSON) return notJson(context);
    const parsed = coachBulkImportRequestSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(context, 'validation', `dryRun と coaches（1回に${COACH_BULK_IMPORT_MAX_ROWS}名まで）を送ってください。`, 400);
    }
    try {
      const results = await importCoaches(context.env, parsed.data.coaches, parsed.data.dryRun);
      logBulkImport('coaches', parsed.data.dryRun, results.map((result) => result.status));
      return context.json(coachBulkImportResponseSchema.parse({ results }));
    } catch (caught) {
      return internalError(context, caught, 'maintenance.coaches.import', 'コーチを取り込めませんでした。');
    }
  });

  routes.post('/children', async (context) => {
    const body = await jsonBody(context);
    if (body === NOT_JSON) return notJson(context);
    const parsed = childBulkImportRequestSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(context, 'validation', `dryRun・actorEmail と children（1回に${CHILD_BULK_IMPORT_MAX_ROWS}名まで）を送ってください。`, 400);
    }
    try {
      const results = await importChildren(context.env, parsed.data.actorEmail, parsed.data.children, parsed.data.dryRun);
      logBulkImport('children', parsed.data.dryRun, results.map((result) => result.status));
      return context.json(childBulkImportResponseSchema.parse({ results }));
    } catch (caught) {
      if (caught instanceof BulkImportError) return jsonError(context, 'validation', caught.message, 400);
      return internalError(context, caught, 'maintenance.children.import', 'お子さまを取り込めませんでした。');
    }
  });

  return routes;
}
