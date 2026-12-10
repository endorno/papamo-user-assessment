import type { Env } from '../env';

/**
 * 管理者の判定。メニュー構築サイト（lesson-admin）の worker/lib/admin-access.ts と同じ規則にする
 * （管理者は lesson-admin と同じ人。AGENTS.md §2.1）。
 * - ADMIN_USER_EMAILS（メール）か ADMIN_USER_IDS（Supabase のユーザーID）のどちらかに当たれば管理者
 * - メールは大文字・小文字を区別しない。値の前後の空白は無視する
 * - 両方とも空なら誰も管理者にしない（設定漏れで全員に開かないため）
 * lesson-admin が Supabase の role（app_metadata）へ移ったら、ここだけをトークンの claim を読む形に差し替える。
 */
export interface AdminAllowlist {
  ids: Set<string>;
  emails: Set<string>;
}

function parseAllowedValues(rawValue: string | undefined): string[] {
  if (!rawValue) return [];
  return rawValue
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function adminAllowlistOf(env: Pick<Env, 'ADMIN_USER_EMAILS' | 'ADMIN_USER_IDS'>): AdminAllowlist {
  return {
    ids: new Set(parseAllowedValues(env.ADMIN_USER_IDS)),
    emails: new Set(parseAllowedValues(env.ADMIN_USER_EMAILS).map((email) => email.toLowerCase())),
  };
}

export function isListedAdmin(allowlist: AdminAllowlist, user: { id: string; email?: string | null }): boolean {
  if (allowlist.ids.size === 0 && allowlist.emails.size === 0) return false;
  const email = user.email?.toLowerCase();
  return allowlist.ids.has(user.id) || (email ? allowlist.emails.has(email) : false);
}

export function isAdminCoach(
  env: Pick<Env, 'ADMIN_USER_EMAILS' | 'ADMIN_USER_IDS'>,
  coach: { id: string; email: string },
): boolean {
  return isListedAdmin(adminAllowlistOf(env), coach);
}
