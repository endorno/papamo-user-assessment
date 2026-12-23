import { useCallback, useEffect, useMemo, useRef, useState, Fragment, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';

import {
  ADMIN_CHILD_SCOPES,
  ADMIN_CHILD_SORTS,
  adminChildrenQuerySchema,
  adminChildrenResponseSchema,
  type AdminChild,
  type AdminChildrenQuery,
  type AdminChildrenResponse,
  type AdminChildScope,
  type AdminChildSort,
  type AdminCoach,
} from '@papamo/shared';
import { useAdminCoaches } from '../api/admin';
import { apiRequest } from '../api/client';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { AdminPageHead } from '../components/AdminPageHead';
import { AppHeader } from '../components/AppHeader';
import { ChildStatusBadge } from '../components/ChildStatusBadge';
import { CoachCombobox } from '../components/CoachCombobox';
import { ChildMemberNumber } from '../components/MemberNumber';
import { Pagination } from '../components/Pagination';
import {
  coachLabel,
  compareCoachLabels,
  formatCount,
  isInactiveCoach,
  lastSeenDate,
  ownerOf,
  pageRangeLabel,
  rememberChildrenSearch,
  INACTIVE_COACH_DAYS,
} from '../utils/admin';
import { formatJapaneseDate, honorificLabel } from '../utils/display';
import adminStyles from '../styles/admin.module.css';
import styles from '../styles/page.module.css';

/** 打ち終わるのを待ってから探す（1文字ごとに問い合わせない）。 */
const SEARCH_DELAY_MS = 300;

/** 表の「ほかの担当」に名前を出す人数。多い分は「ほかN名」にまとめる。 */
const MEMBER_NAMES_SHOWN = 2;

const LOAD_ERROR = 'お子さまの一覧を読み込めませんでした。';

const SCOPE_LABELS: Record<AdminChildScope, string> = { active: '在籍中', archived: 'アーカイブ中', all: 'すべて' };
const SORT_LABELS: Record<AdminChildSort, string> = { state: '対応が必要な順', name: 'お名前順', created: '登録が新しい順' };
/**
 * 状態は完了した回で決める。入力中の回があっても「入力中」にはまとめず、未完了の子どもを
 * 初回未実施・次回が近い・予定どおりに分けて見られるようにする（入力中は「最後のアセスメント」の欄に出す）。
 */
const STATE_FILTERS = [
  { key: 'all', label: 'すべて' },
  { key: 'first', label: '初回未実施' },
  { key: 'due', label: '次回が近い・過ぎている' },
  { key: 'ok', label: '予定どおり' },
] as const;

/** 既定と違う条件だけを URL に残す（API にも同じ形で送る）。 */
function searchOf(query: AdminChildrenQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.coach) params.set('coach', query.coach);
  if (query.coach && query.role === 'owner') params.set('role', 'owner');
  if (query.scope !== 'active') params.set('scope', query.scope);
  if (query.state !== 'all') params.set('state', query.state);
  if (query.sort !== 'state') params.set('sort', query.sort);
  if (query.page > 1) params.set('page', String(query.page));
  return params.toString();
}

function readQuery(params: URLSearchParams): AdminChildrenQuery {
  return adminChildrenQuerySchema.parse(Object.fromEntries(params));
}

/** 表の中のコーチ名。絞り込みで選んだコーチは、どの立場で担当しているかが分かるように強調する。 */
function CoachName({ coach, selected }: { coach: AdminCoach | undefined; selected: boolean }) {
  return selected ? <mark className={adminStyles.selectedCoach}>{coachLabel(coach)}</mark> : <>{coachLabel(coach)}</>;
}

function ChildRow({
  child,
  coachById,
  selectedCoachId,
}: {
  child: AdminChild;
  coachById: ReadonlyMap<string, AdminCoach>;
  selectedCoachId: string | undefined;
}) {
  const owner = ownerOf(child);
  const ownerCoach = owner ? coachById.get(owner.coachId) : undefined;
  // 選んだコーチが「ほかN名」に隠れると、一覧に出ている理由が分からなくなるので先頭に出す。
  const members = child.coaches
    .filter((link) => link.role === 'member')
    .sort((first, second) => Number(second.coachId === selectedCoachId) - Number(first.coachId === selectedCoachId));
  const latest = child.latestCompleted;
  return (
    <tr>
      <td>
        <Link className={adminStyles.childLink} to={`/admin/children/${child.id}`}>
          {child.name}{honorificLabel(child.honorific)}
        </Link>
        {' '}<ChildMemberNumber memberNumber={child.memberNumber} />
        {child.archivedAt ? <span className={adminStyles.archivedTag}>アーカイブ中</span> : null}
        <span className={adminStyles.cellSub}>{child.grade.name}</span>
      </td>
      <td data-label="オーナー">
        {owner ? <CoachName coach={ownerCoach} selected={owner.coachId === selectedCoachId} /> : <span className={adminStyles.noOwnerTag}>オーナーなし</span>}
        {/* コーチで絞り込んでいるときは、そのコーチの最終利用を上の欄に出すので、行ごとには繰り返さない。 */}
        {ownerCoach && !child.archivedAt && owner?.coachId !== selectedCoachId && isInactiveCoach(ownerCoach) ? (
          <span className={adminStyles.inactiveTag}>{INACTIVE_COACH_DAYS}日以上利用なし</span>
        ) : null}
      </td>
      <td data-label="ほかの担当">
        {members.length ? (
          <>
            {members.slice(0, MEMBER_NAMES_SHOWN).map((link, index) => (
              <Fragment key={link.coachId}>
                {index > 0 ? '、' : ''}
                <CoachName coach={coachById.get(link.coachId)} selected={link.coachId === selectedCoachId} />
              </Fragment>
            ))}
            {members.length > MEMBER_NAMES_SHOWN ? `、ほか${members.length - MEMBER_NAMES_SHOWN}名` : ''}
          </>
        ) : <span className={adminStyles.cellMuted}>なし</span>}
      </td>
      <td data-label="状態"><ChildStatusBadge state={child.state} /></td>
      <td data-label="最後のアセスメント">
        {/* 行を低く保つため、その回の担当は詳細にだけ出す。 */}
        {latest ? `第${latest.seqNo}回 ${formatJapaneseDate(latest.assessedOn)}` : <span className={adminStyles.cellMuted}>未実施</span>}
        {child.draft ? <span className={adminStyles.cellSub}>第{child.draft.seqNo}回を入力中</span> : null}
      </td>
    </tr>
  );
}

/** コーチで絞り込んでいるときに、そのコーチの担当の人数と最終利用を出す。 */
function SelectedCoachCard({
  coach,
  summary,
  ownerOnly,
  onOwnerOnlyChange,
}: {
  coach: AdminCoach | undefined;
  summary: { activeChildren: number; ownedChildren: number } | undefined;
  ownerOnly: boolean;
  onOwnerOnlyChange: (value: boolean) => void;
}) {
  const inactive = coach ? isInactiveCoach(coach) : false;
  return (
    <div className={adminStyles.selectedCoach}>
      <div>
        <p className={adminStyles.selectedCoachName}>{coach ? `${coachLabel(coach)}の担当` : '選んだコーチの担当'}</p>
        <p className={adminStyles.selectedCoachMeta}>
          {summary ? `在籍中の担当 ${formatCount(summary.activeChildren)}名（うちオーナー ${formatCount(summary.ownedChildren)}名）` : null}
          {summary && coach ? '・' : null}
          {coach ? (inactive
            ? <span className={adminStyles.inactiveTag}>{INACTIVE_COACH_DAYS}日以上利用なし</span>
            : `最終利用 ${formatJapaneseDate(lastSeenDate(coach))}`) : null}
        </p>
      </div>
      <label className={adminStyles.checkField}>
        <input type="checkbox" checked={ownerOnly} onChange={(event) => onOwnerOnlyChange(event.target.checked)} />
        オーナーのお子さまだけ
      </label>
    </div>
  );
}

/**
 * 管理画面：すべてのお子さまの一覧（AGENTS.md §2.2）。数千〜1万名を想定し、検索・絞り込み・並べ替え・ページ分けは API で行う。
 * 条件は URL に残し、お子さまの詳細から戻ったときに同じ一覧・同じページを見られるようにする。
 */
export function AdminChildrenPage() {
  const { session } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = readQuery(searchParams);
  const search = searchOf(query);
  const path = `/admin/children${search ? `?${search}` : ''}`;
  const directory = useAdminCoaches();
  const [result, setResult] = useState<{ path: string; data: AdminChildrenResponse | null; error: string | null } | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const tableTopRef = useRef<HTMLDivElement>(null);

  /** 条件を変える。ページを指定しなければ1ページ目に戻す。 */
  const updateQuery = useCallback((changes: Partial<AdminChildrenQuery>) => {
    setSearchParams((current) => new URLSearchParams(searchOf({ ...readQuery(current), page: 1, ...changes })), { replace: true });
  }, [setSearchParams]);

  // 検索欄は打っている途中の文字を持ち、少し待ってから URL（と一覧）に反映する。
  const [keyword, setKeyword] = useState(query.q);
  const [appliedKeyword, setAppliedKeyword] = useState(query.q);
  if (appliedKeyword !== query.q) {
    // 戻る・進むなどで URL の検索語が変わったら、欄もそろえる（打っている途中の空白は消さない）。
    setAppliedKeyword(query.q);
    if (keyword.trim() !== query.q) setKeyword(query.q);
  }
  useEffect(() => {
    const trimmed = keyword.trim();
    if (trimmed === query.q) return undefined;
    const timer = window.setTimeout(() => updateQuery({ q: trimmed }), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [keyword, query.q, updateQuery]);

  useEffect(() => {
    rememberChildrenSearch(search);
  }, [search]);

  // トークンの更新で読み直さない（条件を変えたときだけ読む）。
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const hasSession = Boolean(session);

  useEffect(() => {
    const currentSession = sessionRef.current;
    if (!hasSession || !currentSession) return undefined;
    let active = true;
    void apiRequest<unknown>(path, currentSession)
      .then((response) => {
        const parsed = adminChildrenResponseSchema.safeParse(response);
        if (!parsed.success) throw new Error(LOAD_ERROR);
        if (active) setResult({ path, data: parsed.data, error: null });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        const message = caught instanceof Error ? caught.message : LOAD_ERROR;
        // 前の一覧は残したまま、読み込めなかったことを知らせる。
        setResult((previous) => ({ path, data: previous?.data ?? null, error: message }));
      });
    return () => {
      active = false;
    };
  }, [hasSession, path, reloadCount]);

  const data = result?.data ?? null;
  const loading = result?.path !== path;
  const error = !loading ? result?.error ?? null : null;

  const coachById = useMemo(() => {
    const map = new Map<string, AdminCoach>((directory.coaches ?? []).map((coach) => [coach.id, coach]));
    // 一覧の応答のほうが新しいので、同じコーチは上書きする。
    for (const coach of data?.coaches ?? []) map.set(coach.id, coach);
    return map;
  }, [directory.coaches, data]);
  const comboCoaches = useMemo(
    () => [...(directory.coaches ?? [])].filter((coach) => coach.displayName || coach.activeChildren > 0).sort(compareCoachLabels),
    [directory.coaches],
  );
  const selectedCoach = query.coach ? coachById.get(query.coach) : undefined;
  const selectedSummary = query.coach ? directory.coaches?.find((coach) => coach.id === query.coach) : undefined;

  function changePage(page: number) {
    updateQuery({ page });
    tableTopRef.current?.scrollIntoView?.({ block: 'start' });
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateQuery({ q: keyword.trim() });
  }

  const hasFilters = Boolean(query.q || query.coach || query.scope !== 'active' || query.state !== 'all');
  const counts = data?.counts;
  const stateCountOf = (key: (typeof STATE_FILTERS)[number]['key']) => {
    if (!counts) return null;
    if (key === 'all') return query.scope === 'all' ? counts.active + counts.archived : counts.active;
    return counts.states[key];
  };
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '担当の子ども', to: '/' }, { label: '管理' }]} />
      <main className={styles.page}>
        <div className={adminStyles.adminInner}>
          <AdminPageHead
            title="すべてのお子さま"
            description="担当していないお子さまも見られます。レポートは閲覧だけで、入力を直すときは詳細から自分を担当に追加します。"
          />
          <div className={adminStyles.pageActions}>
            <Link className={styles.primaryButton} to="/admin/children/new">＋ ほかのコーチのお子さまを登録</Link>
          </div>

          <section className={adminStyles.filterPanel} aria-label="絞り込み">
            <form className={`${adminStyles.filterField} ${adminStyles.searchField}`} role="search" onSubmit={submitSearch}>
              <label htmlFor="admin-search">探す</label>
              <input
                id="admin-search"
                type="search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="お名前・会員番号・共有コード・コーチ名・メール"
                autoComplete="off"
                enterKeyHint="search"
              />
            </form>
            <div className={adminStyles.filterField}>
              <label id="admin-coach-filter-label" htmlFor="admin-coach-filter">コーチ</label>
              <CoachCombobox
                id="admin-coach-filter"
                coaches={comboCoaches}
                value={query.coach ?? null}
                selected={selectedCoach}
                onChange={(coachId) => updateQuery({ coach: coachId ?? undefined, role: 'any' })}
                describe={(coach) => `担当 ${formatCount(coach.activeChildren)}名`}
                unavailableMessage={directory.error}
              />
            </div>
            <label className={adminStyles.filterField}>
              在籍
              <select value={query.scope} onChange={(event) => updateQuery({ scope: event.target.value as AdminChildScope })}>
                {ADMIN_CHILD_SCOPES.map((scope) => {
                  const count = !counts ? null : scope === 'active' ? counts.active : scope === 'archived' ? counts.archived : counts.active + counts.archived;
                  return <option key={scope} value={scope}>{SCOPE_LABELS[scope]}{count === null ? '' : `（${formatCount(count)}）`}</option>;
                })}
              </select>
            </label>
            <label className={adminStyles.filterField}>
              並び
              <select value={query.sort} onChange={(event) => updateQuery({ sort: event.target.value as AdminChildSort })}>
                {ADMIN_CHILD_SORTS.map((sort) => <option key={sort} value={sort}>{SORT_LABELS[sort]}</option>)}
              </select>
            </label>
          </section>

          {query.coach ? (
            <SelectedCoachCard
              coach={selectedCoach}
              summary={selectedSummary}
              ownerOnly={query.role === 'owner'}
              onOwnerOnlyChange={(ownerOnly) => updateQuery({ role: ownerOnly ? 'owner' : 'any' })}
            />
          ) : null}

          {/* アーカイブ中のお子さまには状態が無いので、状態の絞り込みは出さない。 */}
          {query.scope !== 'archived' ? (
            <div className={adminStyles.stateFilter} role="group" aria-label="状態で絞り込む">
              {STATE_FILTERS.map((filter) => {
                const count = stateCountOf(filter.key);
                return (
                  <button
                    key={filter.key}
                    type="button"
                    aria-pressed={query.state === filter.key}
                    onClick={() => updateQuery({ state: filter.key })}
                  >
                    {filter.label}
                    {count === null ? null : <span className={adminStyles.stateCount}>{formatCount(count)}</span>}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className={adminStyles.resultBar} ref={tableTopRef}>
            <p aria-live="polite">
              {data ? pageRangeLabel(data.total, data.page, data.pageSize) : null}
              {loading ? <span className={adminStyles.loadingText}>{data ? '・' : ''}読み込み中…</span> : null}
            </p>
            {hasFilters ? (
              <button className={adminStyles.clearButton} type="button" onClick={() => setSearchParams(new URLSearchParams(), { replace: true })}>
                条件をすべて外す
              </button>
            ) : null}
          </div>

          {error ? (
            <div className={styles.errorPanel} role="alert">
              <p>{error}</p>
              <button className={styles.secondaryButton} type="button" onClick={() => setReloadCount((count) => count + 1)}>もう一度読み込む</button>
            </div>
          ) : null}

          {data && data.children.length ? (
            <div className={adminStyles.tableWrap} aria-busy={loading}>
              <table className={adminStyles.table}>
                <thead>
                  <tr>
                    <th scope="col">お子さま</th>
                    <th scope="col">オーナー</th>
                    <th scope="col">ほかの担当</th>
                    <th scope="col">状態</th>
                    <th scope="col">最後のアセスメント</th>
                  </tr>
                </thead>
                <tbody>
                  {data.children.map((child) => (
                    <ChildRow child={child} coachById={coachById} selectedCoachId={query.coach} key={child.id} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {data && !data.children.length && !loading ? (
            <section className={styles.panel}>
              <p className={styles.muted}>条件に合うお子さまはいません。</p>
            </section>
          ) : null}
          {data ? <Pagination page={data.page} pageCount={pageCount} onChange={changePage} label="お子さまの一覧のページ" /> : null}
        </div>
      </main>
    </div>
  );
}
