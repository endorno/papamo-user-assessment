import type { Context } from 'hono';
import type { JWTPayload } from 'jose';

import type { DriveConnector } from './services/google-drive';
import type { ReportPdfRenderer } from './services/report-pdf';

export type Env = Omit<
  WorkerBindings,
  'APP_ENV' | 'NON_PRODUCTION_TOOLS_ENABLED' | 'GOOGLE_SERVICE_ACCOUNT_KEY' | 'ADMIN_USER_EMAILS' | 'ANALYTICS_SPREADSHEET_ID' | 'APP_ORIGIN'
> & {
  APP_ENV: 'local' | 'staging' | 'production';
  NON_PRODUCTION_TOOLS_ENABLED: 'true' | 'false';
  /**
   * 管理者の許可リスト（カンマ区切り）。lesson-admin と同じ名前・同じ判定（services/admin-access.ts）。
   * wrangler types は値そのものを型にするため、文字列として宣言し直す。ID は Supabase のプロジェクトごとに違うので、
   * 本番・staging はメールだけを使い、ID はローカルで使いたいときだけ .dev.vars に置く。
   */
  ADMIN_USER_EMAILS?: string;
  ADMIN_USER_IDS?: string;
  /**
   * Googleドライブへ保存するサービスアカウントの鍵（JSON）。`wrangler secret put` で入れる Secret のため、
   * wrangler types は .dev.vars にあるときしか型を出さない。設定していない環境があるので optional で宣言する。
   */
  GOOGLE_SERVICE_ACCOUNT_KEY?: string;
  /** 集計用のスプレッドシートの ID。空なら書き出さない（services/analytics-sheet.ts）。 */
  ANALYTICS_SPREADSHEET_ID?: string;
  /** このツールの公開先（例 https://user-assessment.heyasupo-lab.com）。リクエストの無い定期実行でリンクを作るのに使う。 */
  APP_ORIGIN?: string;
  /**
   * 保守用API（/api/maintenance/*）のトークン。使うときだけ `wrangler secret put` で入れ、使い終わったら消す。
   * 入っていない（または短すぎる）間は、保守用API は 404 を返す（routes/maintenance.ts）。
   */
  MAINTENANCE_TOKEN?: string;
};

export interface CoachRecord {
  id: string;
  email: string;
  displayName: string | null;
}

export interface AppVariables {
  coach: CoachRecord;
  /** 管理者（/admin を使える）か。認証のたびに許可リストから判定する（services/admin-access.ts）。 */
  isAdmin: boolean;
  token: JWTPayload;
  renderPdf: ReportPdfRenderer;
  drive: DriveConnector;
}

export type AppContext = Context<{
  Bindings: Env;
  Variables: AppVariables;
}>;
