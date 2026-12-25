import {
  apiHealthResponseSchema,
  coachDriveFolderResponseSchema,
  meResponseSchema,
  updateMeRequestSchema,
} from '@papamo/shared';
import { Hono } from 'hono';
import { authMiddleware, onboardingMiddleware } from './middleware/auth';
import { internalError, jsonError } from './http/errors';
import type { AppVariables, CoachRecord, Env } from './env';
import { coachDriveFolderId, updateCoachDisplayName } from './services/coaches';
import { childrenRoutes } from './routes/children';
import { assessmentsRoutes } from './routes/assessments';
import { devToolsRoutes } from './routes/dev-tools';
import { adminRoutes } from './routes/admin';
import { maintenanceRoutes } from './routes/maintenance';
import { renderReportPdf, type ReportPdfRenderer } from './services/report-pdf';
import { connectGoogleDrive, driveFailureMessage, driveFolderUrl, type DriveConnector } from './services/google-drive';
import { runAnalyticsExport } from './services/analytics-sheet';
import { logDriveFailure, openCoachFolder } from './services/report-drive';

// テストではヘッドレス Chrome と Googleドライブを使わないよう、PDF生成と Drive の接続を差し替えられるようにする。
export function createApi(
  auth = authMiddleware,
  { renderPdf = renderReportPdf, drive = connectGoogleDrive }: { renderPdf?: ReportPdfRenderer; drive?: DriveConnector } = {},
) {
  const app = new Hono<{
    Bindings: Env;
    Variables: AppVariables;
  }>();

  // 保守用API はコーチのログインではなく保守用のトークンで守るので、ログインの確認より前に置く
  // （Hono は登録順に処理し、応答を返したらそこで止まる）。
  app.route('/api/maintenance', maintenanceRoutes(drive));

  app.use('/api/*', auth);
  app.use('/api/*', onboardingMiddleware);
  app.use('/api/*', async (context, next) => {
    context.set('renderPdf', renderPdf);
    context.set('drive', drive);
    await next();
  });

  app.get('/api/health', (context) => {
    const response = apiHealthResponseSchema.parse({
      status: 'ok',
      service: 'api',
    });

    return context.json(response);
  });

  async function meResponse(env: Env, coach: CoachRecord, isAdmin: boolean) {
    const folderId = await coachDriveFolderId(env, coach.id);
    return meResponseSchema.parse({
      id: coach.id,
      email: coach.email,
      displayName: coach.displayName,
      driveFolderUrl: folderId ? driveFolderUrl(folderId) : null,
      driveEnabled: drive(env) !== null,
      isAdmin,
    });
  }

  app.get('/api/me', async (context) => {
    return context.json(await meResponse(context.env, context.get('coach'), context.get('isAdmin')));
  });

  // 自分のコーチフォルダを開く。無ければ作り、閲覧権限を付けてから URL を返す（お子さまのフォルダと同じく、開くたびに直す）。
  app.post('/api/me/drive-folder', async (context) => {
    const connection = drive(context.env);
    if (!connection) {
      return jsonError(context, 'not_found', 'Googleドライブへの保存は設定されていません。', 404);
    }
    const coachId = context.get('coach').id;
    try {
      return context.json(coachDriveFolderResponseSchema.parse(await openCoachFolder(context.env, connection, coachId)));
    } catch (caught) {
      logDriveFailure('open_coach_folder', { coachId }, caught);
      return jsonError(
        context,
        'internal',
        driveFailureMessage(caught, 'Googleドライブのフォルダを開けませんでした。少し待ってからもう一度お試しください。続くときは管理者に連絡してください。'),
        500,
      );
    }
  });

  app.put('/api/me', async (context) => {
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return jsonError(context, 'validation', '入力内容を確認してください。', 400);
    }

    const parsed = updateMeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        context,
        'validation',
        parsed.error.issues[0]?.message ?? '表示名を入力してください。',
        400,
      );
    }

    try {
      const coach = await updateCoachDisplayName(
        context.env,
        context.get('coach').id,
        parsed.data.displayName,
      );
      context.set('coach', coach);
      return context.json(await meResponse(context.env, coach, context.get('isAdmin')));
    } catch (caught) {
      return internalError(context, caught, 'coach.update_display_name', '表示名を保存できませんでした。');
    }
  });

  app.route('/api/children', childrenRoutes);
  app.route('/api/assessments', assessmentsRoutes);
  app.route('/api/dev-tools', devToolsRoutes);
  app.route('/api/admin', adminRoutes);

  app.all('/api/*', (context) => {
    return context.json(
      {
        error: {
          code: 'not_found',
          message: '指定された API は見つかりません。',
        },
      },
      404,
    );
  });

  app.onError((caught, context) => {
    return internalError(context, caught, 'api.unhandled');
  });

  return app;
}

export const api = createApi();

export default {
  fetch(request: Request, env: Env, executionContext: ExecutionContext) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      return api.fetch(request, env, executionContext);
    }

    return env.ASSETS.fetch(request);
  },

  // 定期実行は集計用シートへの書き出しだけ（wrangler.toml の [triggers]）。失敗は投げて、Cloudflare の実行履歴にも失敗と残す。
  async scheduled(_controller: ScheduledController, env: Env) {
    await runAnalyticsExport(env);
  },
} satisfies ExportedHandler<Env>;
