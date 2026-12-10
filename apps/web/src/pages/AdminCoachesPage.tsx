import { useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router';

import { todayInJst, type AdminCoachSummary } from '@papamo/shared';
import { useAdminCoaches } from '../api/admin';
import { useMe } from '../app/MeContext';
import { AdminPageHead } from '../components/AdminPageHead';
import { AppHeader } from '../components/AppHeader';
import { Pagination } from '../components/Pagination';
import {
  coachLabel,
  compareCoachLabels,
  formatCount,
  isInactiveCoach,
  lastSeenDate,
  matchesCoach,
  pageRangeLabel,
  INACTIVE_COACH_DAYS,
} from '../utils/admin';
import { formatJapaneseDate } from '../utils/display';
import adminStyles from '../styles/admin.module.css';
import styles from '../styles/page.module.css';

/** 1ページに出すコーチの人数。 */
const COACHES_PER_PAGE = 50;

const FILTERS = [
  { key: 'all', label: 'すべて' },
  { key: 'assigned', label: '担当あり' },
  { key: 'inactive', label: `${INACTIVE_COACH_DAYS}日以上利用なし` },
  { key: 'unregistered', label: '表示名が未登録' },
] as const;
type Filter = (typeof FILTERS)[number]['key'];

const SORTS = [
  { key: 'name', label: '名前順' },
  { key: 'children', label: '担当が多い順' },
  { key: 'lastSeen', label: '最終利用が古い順' },
] as const;
type Sort = (typeof SORTS)[number]['key'];

function pick<T extends readonly { key: string }[]>(options: T, value: string | null, fallback: T[number]['key']): T[number]['key'] {
  return options.some((option) => option.key === value) ? value as T[number]['key'] : fallback;
}

function matchesFilter(coach: AdminCoachSummary, filter: Filter, today: string) {
  if (filter === 'assigned') return coach.activeChildren > 0;
  if (filter === 'inactive') return isInactiveCoach(coach, today);
  if (filter === 'unregistered') return !coach.displayName;
  return true;
}

function compareCoaches(sort: Sort) {
  return (first: AdminCoachSummary, second: AdminCoachSummary) => {
    if (sort === 'children') return second.activeChildren - first.activeChildren || compareCoachLabels(first, second);
    if (sort === 'lastSeen') return first.lastSeenAt.localeCompare(second.lastSeenAt) || compareCoachLabels(first, second);
    return compareCoachLabels(first, second);
  };
}

/**
 * 管理画面：コーチの一覧。担当の人数・最終利用を見て、退職などで連絡がつかないオーナーを探す（docs/coach-offboarding.md）。
 * コーチは数百名なので一度に読み、絞り込み・並べ替え・ページ分けは画面の側で行う。条件は URL に残す。
 */
export function AdminCoachesPage() {
  const { me } = useMe();
  const { coaches, error } = useAdminCoaches();
  const [searchParams, setSearchParams] = useSearchParams();
  const tableTopRef = useRef<HTMLDivElement>(null);
  const keyword = searchParams.get('q') ?? '';
  const filter = pick(FILTERS, searchParams.get('filter'), 'all');
  const sort = pick(SORTS, searchParams.get('sort'), 'name');
  const requestedPage = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const today = todayInJst();

  function updateParams(changes: Record<string, string | null>) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      // 条件を変えたら1ページ目に戻す。
      if (!('page' in changes)) next.delete('page');
      return next;
    }, { replace: true });
  }

  const filtered = useMemo(
    () => (coaches ?? []).filter((coach) => matchesCoach(coach, keyword) && matchesFilter(coach, filter, today)).sort(compareCoaches(sort)),
    [coaches, keyword, filter, sort, today],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / COACHES_PER_PAGE));
  const page = Math.min(requestedPage, pageCount);
  const rows = filtered.slice((page - 1) * COACHES_PER_PAGE, page * COACHES_PER_PAGE);
  // 退職などでオーナーに連絡がつかないお子さまがいないか、真っ先に目に入るようにする。
  const inactiveOwners = (coaches ?? []).filter((coach) => coach.ownedChildren > 0 && isInactiveCoach(coach, today));

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '担当の子ども', to: '/' }, { label: '管理' }]} />
      <main className={styles.page}>
        <div className={adminStyles.adminInner}>
          <AdminPageHead
            title="コーチ"
            description="担当しているお子さまの人数と、最後にこのツールを使った日を確かめられます。退職したコーチのお子さまは「担当のお子さま」から引き継ぎます。"
          />

          {error ? <div className={styles.errorPanel} role="alert"><p>{error}</p></div> : null}
          {!coaches && !error ? <p className={styles.muted} aria-live="polite">コーチの一覧を読み込み中…</p> : null}

          {coaches ? (
            <>
              {inactiveOwners.length ? (
                <div className={adminStyles.notice}>
                  <p>
                    {INACTIVE_COACH_DAYS}日以上このツールを使っていないコーチのうち、{inactiveOwners.length}名が在籍中のお子さまのオーナーです。
                    退職などで連絡がつかない場合は、オーナーを引き継いでください。
                  </p>
                  {filter !== 'inactive' ? (
                    <button type="button" onClick={() => updateParams({ filter: 'inactive', sort: 'children' })}>該当するコーチを表示</button>
                  ) : null}
                </div>
              ) : null}

              <section className={`${adminStyles.filterPanel} ${adminStyles.coachFilterPanel}`} aria-label="絞り込み">
                <label className={`${adminStyles.filterField} ${adminStyles.searchField}`}>
                  探す
                  <input
                    type="search"
                    value={keyword}
                    onChange={(event) => updateParams({ q: event.target.value || null })}
                    placeholder="名前・メール"
                    autoComplete="off"
                  />
                </label>
                <label className={adminStyles.filterField}>
                  表示
                  <select value={filter} onChange={(event) => updateParams({ filter: event.target.value === 'all' ? null : event.target.value })}>
                    {FILTERS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
                </label>
                <label className={adminStyles.filterField}>
                  並び
                  <select value={sort} onChange={(event) => updateParams({ sort: event.target.value === 'name' ? null : event.target.value })}>
                    {SORTS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
                </label>
              </section>

              <div className={adminStyles.resultBar} ref={tableTopRef}>
                <p aria-live="polite">{pageRangeLabel(filtered.length, page, COACHES_PER_PAGE)}</p>
              </div>

              {rows.length ? (
                <div className={adminStyles.tableWrap}>
                  <table className={`${adminStyles.table} ${adminStyles.coachesTable}`}>
                    <thead>
                      <tr>
                        <th scope="col">コーチ</th>
                        <th scope="col">担当（在籍中）</th>
                        <th scope="col">うちオーナー</th>
                        <th scope="col">最終利用</th>
                        <th scope="col"><span className={styles.visuallyHidden}>操作</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((coach) => (
                        <tr key={coach.id}>
                          <td>
                            <strong>{coachLabel(coach)}</strong>{coach.id === me?.id ? '（自分）' : ''}
                            {!coach.displayName ? <span className={adminStyles.archivedTag}>表示名が未登録</span> : null}
                            {coach.displayName ? <span className={adminStyles.cellSub}>{coach.email}</span> : null}
                          </td>
                          <td data-label="担当" className={adminStyles.numberCell}>{formatCount(coach.activeChildren)}名</td>
                          <td data-label="うちオーナー" className={adminStyles.numberCell}>{formatCount(coach.ownedChildren)}名</td>
                          <td data-label="最終利用">
                            {formatJapaneseDate(lastSeenDate(coach))}
                            {isInactiveCoach(coach, today) ? <span className={adminStyles.inactiveTag}>{INACTIVE_COACH_DAYS}日以上利用なし</span> : null}
                          </td>
                          <td className={adminStyles.actionCell}>
                            <Link className={adminStyles.rowLink} to={`/admin?coach=${encodeURIComponent(coach.id)}`}>
                              担当のお子さま<span className={styles.visuallyHidden}>（{coachLabel(coach)}）</span>
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <section className={styles.panel}>
                  <p className={styles.muted}>条件に合うコーチはいません。</p>
                </section>
              )}
              <Pagination
                page={page}
                pageCount={pageCount}
                onChange={(next) => {
                  updateParams({ page: next > 1 ? String(next) : null });
                  tableTopRef.current?.scrollIntoView?.({ block: 'start' });
                }}
                label="コーチの一覧のページ"
              />
            </>
          ) : null}
        </div>
      </main>
    </div>
  );
}
