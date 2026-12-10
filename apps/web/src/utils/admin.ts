import {
  daysBetween,
  formatCoachName,
  todayInJst,
  type AdminChild,
  type AdminCoach,
} from '@papamo/shared';

/** これより長く使っていないコーチは、退職などでオーナーがいなくなっていないか確かめられるよう印を付ける。 */
export const INACTIVE_COACH_DAYS = 60;

/** 画面に出すコーチ名。表示名を登録していないコーチはメールで見分ける。 */
export function coachLabel(coach: AdminCoach | undefined): string {
  if (!coach) return '（不明なコーチ）';
  return coach.displayName ? formatCoachName(coach.displayName) : coach.email;
}

/** 最後にこのツールを使った日（日本時間の YYYY-MM-DD）。 */
export function lastSeenDate(coach: AdminCoach): string {
  return todayInJst(new Date(coach.lastSeenAt));
}

/** 最後にこのツールを使ってから何日たったか（日本時間の日付で数える）。 */
export function daysSinceLastSeen(coach: AdminCoach, today = todayInJst()): number {
  return daysBetween(lastSeenDate(coach), today);
}

export function isInactiveCoach(coach: AdminCoach, today = todayInJst()): boolean {
  return daysSinceLastSeen(coach, today) >= INACTIVE_COACH_DAYS;
}

export function ownerOf(child: AdminChild) {
  return child.coaches.find((link) => link.role === 'owner');
}

/** コーチの名前（「コーチ」まで打っても当たる）とメールで探す。メールは大文字・小文字を問わない。 */
export function matchesCoach(coach: AdminCoach, keyword: string): boolean {
  const query = keyword.trim();
  if (!query) return true;
  return coachLabel(coach).includes(query) || coach.email.toLowerCase().includes(query.toLowerCase());
}

/**
 * 名前順。表示名のあるコーチを先に（担当にできるのはこちらだけ）、表示名のないコーチはメールで並べる。
 * 「さとう2」と「さとう10」のような名前の数字は、数の大きさで並べる。
 */
export function compareCoachLabels(first: AdminCoach, second: AdminCoach) {
  if (Boolean(first.displayName) !== Boolean(second.displayName)) return first.displayName ? -1 : 1;
  return (first.displayName ?? first.email).localeCompare(second.displayName ?? second.email, 'ja', { numeric: true });
}

const countFormat = new Intl.NumberFormat('ja-JP');

/** 人数を「1,234」の形で出す。 */
export function formatCount(value: number): string {
  return countFormat.format(value);
}

/** 「1,234名中 51〜100名」。 */
export function pageRangeLabel(total: number, page: number, pageSize: number): string {
  if (total === 0) return '0名';
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return `${formatCount(total)}名中 ${formatCount(from)}〜${formatCount(to)}名`;
}

const CHILDREN_SEARCH_KEY = 'papamo.admin.childrenSearch';

/**
 * お子さまの一覧の条件（URL の検索パラメータ）を覚えておく。詳細からパンくず・タブで戻ったときも、
 * 数千名の一覧の同じページ・同じ条件に戻れるようにするため。
 */
export function rememberChildrenSearch(search: string) {
  try {
    sessionStorage.setItem(CHILDREN_SEARCH_KEY, search);
  } catch {
    // 保存できない環境では、条件なしの一覧へ戻るだけにする。
  }
}

/** 覚えておいた条件つきの、お子さまの一覧への経路。 */
export function childrenListPath(): string {
  try {
    const search = sessionStorage.getItem(CHILDREN_SEARCH_KEY);
    return search ? `/admin?${search}` : '/admin';
  } catch {
    return '/admin';
  }
}
