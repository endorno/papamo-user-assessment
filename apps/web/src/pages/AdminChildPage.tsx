import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import {
  adminChildDetailResponseSchema,
  MEMBER_NUMBER_PLACEHOLDER,
  type AdminAuditLog,
  type AdminChildDetail,
  type AdminCoach,
  type ChildPatchRequest,
} from '@papamo/shared';
import { useAdminCoaches } from '../api/admin';
import { ApiClientError, apiRequest } from '../api/client';
import { useMe } from '../app/MeContext';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { AppHeader } from '../components/AppHeader';
import { ChildProfileForm } from '../components/ChildProfileForm';
import { ChildStatusBadge } from '../components/ChildStatusBadge';
import { CoachCombobox } from '../components/CoachCombobox';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CopyCode } from '../components/CopyCode';
import { ChildMemberNumber } from '../components/MemberNumber';
import { useToast } from '../components/Toast';
import {
  childrenListPath,
  coachLabel,
  compareCoachLabels,
  formatCount,
  isInactiveCoach,
  ownerOf,
  INACTIVE_COACH_DAYS,
} from '../utils/admin';
import {
  formatJapaneseDate,
  formatJapaneseDateTime,
  formatJapaneseMonth,
  genderLabel,
  honorificLabel,
} from '../utils/display';
import adminStyles from '../styles/admin.module.css';
import styles from '../styles/page.module.css';

type Detail = { child: AdminChildDetail; coaches: AdminCoach[] };

/** 確認してから行う操作。 */
type PendingAction =
  | { kind: 'archive' }
  | { kind: 'unarchive' }
  | { kind: 'delete' }
  | CoachAction;

type CoachAction =
  | { kind: 'add'; coachId: string }
  | { kind: 'owner'; coachId: string }
  | { kind: 'remove'; coachId: string };

function readDetail(response: unknown): Detail {
  const parsed = adminChildDetailResponseSchema.safeParse(response);
  if (!parsed.success) throw new Error('お子さまの情報を読み込めませんでした。');
  return parsed.data;
}

function auditMessage(log: AdminAuditLog, coachById: ReadonlyMap<string, AdminCoach>) {
  const target = coachLabel(coachById.get(log.targetCoachId));
  if (log.action === 'add_member') return `${target}を担当に追加しました`;
  if (log.action === 'remove_member') return `${target}を担当から外しました`;
  if (log.action === 'update_child') return '登録情報を直しました';
  if (log.action === 'archive_child') return 'アーカイブしました';
  if (log.action === 'unarchive_child') return 'アーカイブから復元しました';
  if (log.action === 'create_child') return `${target}をオーナーにして登録しました`;
  const previous = log.previousOwnerId ? `（元のオーナー：${coachLabel(coachById.get(log.previousOwnerId))}）` : '';
  return `${target}をオーナーにしました${previous}`;
}

/**
 * 管理画面：お子さまの詳細（AGENTS.md §2.2）。担当していなくても、登録情報・共有コード・担当コーチ・アセスメントの履歴を見られる。
 * 管理者が行えるのは登録情報の修正・担当の付け外し・アーカイブと復元・最初のレポートの前の削除で、削除のほかは操作の記録に残る。アセスメントの入力を直すときは自分を担当に追加して、子どもページから行う。
 */
export function AdminChildPage() {
  const { id } = useParams();
  const { session } = useAuth();
  const { me } = useMe();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const directory = useAdminCoaches();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedCoachId, setSelectedCoachId] = useState('');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  // トークンの更新で読み直さない（開いたときと操作の後だけ読む）。
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const hasSession = Boolean(session);

  useEffect(() => {
    const currentSession = sessionRef.current;
    if (!hasSession || !currentSession || !id) return;
    let active = true;
    void apiRequest<unknown>(`/admin/children/${id}`, currentSession)
      .then((response) => {
        if (active) setDetail(readDetail(response));
      })
      .catch((caught: unknown) => {
        if (active) setLoadError(caught instanceof Error ? caught.message : 'お子さまの情報を読み込めませんでした。');
      });
    return () => {
      active = false;
    };
  }, [hasSession, id]);

  // 詳細の応答には関わったコーチしか載らないので、担当にする候補はコーチの一覧から引く。
  const coachById = useMemo(() => {
    const map = new Map<string, AdminCoach>((directory.coaches ?? []).map((coach) => [coach.id, coach]));
    for (const coach of detail?.coaches ?? []) map.set(coach.id, coach);
    return map;
  }, [directory.coaches, detail]);

  const runAction = useCallback(async (action: PendingAction) => {
    const currentSession = sessionRef.current;
    if (!currentSession || !id || !detail) return;
    setBusy(true);
    setActionError(null);
    const childName = `${detail.child.name}${honorificLabel(detail.child.honorific)}`;
    try {
      if (action.kind === 'delete') {
        await apiRequest(`/admin/children/${id}`, currentSession, { method: 'DELETE' });
        showToast(`${childName}（${detail.child.memberNumber}）の登録を削除しました。`);
        void navigate(childrenListPath(), { replace: true });
        return;
      }
      if (action.kind === 'archive' || action.kind === 'unarchive') {
        setDetail(readDetail(await apiRequest<unknown>(`/admin/children/${id}/${action.kind}`, currentSession, { method: 'POST' })));
        setPending(null);
        setEditingProfile(false);
        showToast(action.kind === 'archive' ? `${childName}をアーカイブしました。` : `${childName}を復元しました。`);
        return;
      }
      const target = action.coachId === me?.id ? '自分' : coachLabel(coachById.get(action.coachId));
      const response = action.kind === 'remove'
        ? await apiRequest<unknown>(`/admin/children/${id}/members/${action.coachId}`, currentSession, { method: 'DELETE' })
        : await apiRequest<unknown>(`/admin/children/${id}/${action.kind === 'owner' ? 'owner' : 'members'}`, currentSession, {
            method: 'POST',
            body: JSON.stringify({ coachId: action.coachId }),
          });
      setDetail(readDetail(response));
      setSelectedCoachId('');
      setPending(null);
      if (action.kind === 'add' && action.coachId === me?.id) {
        showToast(`${childName}を自分の担当に追加しました。子どもページから入力できます。`, {
          action: { label: '子どもページを開く', onClick: () => void navigate(`/children/${id}`) },
        });
      } else if (action.kind === 'add') {
        showToast(`${target}を${childName}の担当に追加しました。`);
      } else if (action.kind === 'owner') {
        showToast(`${target}を${childName}のオーナーにしました。`);
      } else {
        showToast(`${target}を${childName}の担当から外しました。`);
      }
    } catch (caught) {
      setActionError(caught instanceof ApiClientError || caught instanceof Error ? caught.message : '操作できませんでした。');
    } finally {
      setBusy(false);
    }
  }, [coachById, detail, id, me?.id, navigate, showToast]);

  async function saveProfile(values: ChildPatchRequest) {
    if (!session || !id) return;
    setBusy(true);
    setProfileError(null);
    try {
      setDetail(readDetail(await apiRequest<unknown>(`/admin/children/${id}`, session, { method: 'PATCH', body: JSON.stringify(values) })));
      setEditingProfile(false);
      showToast('登録情報を保存しました。');
    } catch (caught) {
      setProfileError(caught instanceof Error ? caught.message : '登録情報を保存できませんでした。');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className={styles.pageFrame}>
        <AppHeader breadcrumbs={[{ label: '管理', to: childrenListPath() }, { label: '読み込みエラー' }]} />
        <main className={styles.page}>
          <div className={styles.errorPanel} role="alert">
            <p>{loadError}</p>
            <Link className={styles.secondaryButton} to={childrenListPath()}>一覧に戻る</Link>
          </div>
        </main>
      </div>
    );
  }
  if (!detail) {
    return (
      <div className={styles.pageFrame}>
        <AppHeader breadcrumbs={[{ label: '管理', to: childrenListPath() }, { label: 'お子さまの詳細' }]} />
        <main className={styles.page}><p className={styles.muted}>お子さまの情報を読み込み中…</p></main>
      </div>
    );
  }

  const { child } = detail;
  const childName = `${child.name}${honorificLabel(child.honorific)}`;
  const owner = ownerOf(child);
  const ownerCoach = owner ? coachById.get(owner.coachId) : undefined;
  const linkedIds = new Set(child.coaches.map((link) => link.coachId));
  const myLink = child.coaches.find((link) => link.coachId === me?.id);
  // 担当にできるのは表示名を登録したコーチだけ（担当一覧を開けるため）。
  const candidates = (directory.coaches ?? [])
    .filter((coach) => coach.displayName && !linkedIds.has(coach.id))
    .sort(compareCoachLabels);
  const registeredByAdmin = child.auditLogs.some((log) => log.action === 'create_child');
  const draft = child.assessments.find((assessment) => assessment.status === 'draft');
  const latestReport = child.assessments.find((assessment) => assessment.reportAvailable);

  function submitAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedCoachId) setPending({ kind: 'add', coachId: selectedCoachId });
  }

  const confirmation = pending ? (() => {
    if (pending.kind === 'archive') {
      return {
        title: `${childName}をアーカイブしますか？`,
        message: '担当しているすべてのコーチの一覧から隠れ、記録は閲覧だけになります。オーナーと担当は変わらず、あとから復元できます。操作は記録に残ります。',
        confirmLabel: 'アーカイブする',
        tone: 'danger' as const,
      };
    }
    if (pending.kind === 'unarchive') {
      return {
        title: `${childName}を復元しますか？`,
        message: '担当しているコーチの一覧に戻り、記録の入力もできるようになります。操作は記録に残ります。',
        confirmLabel: '復元する',
        tone: 'primary' as const,
      };
    }
    if (pending.kind === 'delete') {
      return {
        title: `${childName}の登録を完全に削除しますか？`,
        message: '担当しているすべてのコーチの一覧からも消えます。この操作は取り消せません。',
        confirmLabel: '完全に削除する',
        tone: 'danger' as const,
      };
    }
    const target = pending.coachId === me?.id ? '自分' : coachLabel(coachById.get(pending.coachId));
    if (pending.kind === 'add') {
      return {
        title: `${target}を${childName}の担当に追加しますか？`,
        message: '追加したコーチの担当一覧に出て、記録の閲覧・入力・レポートの作成ができるようになります。操作は記録に残ります。',
        confirmLabel: '担当に追加する',
        tone: 'primary' as const,
      };
    }
    if (pending.kind === 'owner') {
      return {
        title: `${target}を${childName}のオーナーにしますか？`,
        message: `${ownerCoach ? `いまのオーナー（${coachLabel(ownerCoach)}）は担当メンバーになります。` : ''}オーナーを移すコードは作り直し、Googleドライブのフォルダも新しいオーナーのフォルダへ移します。操作は記録に残ります。`,
        confirmLabel: 'オーナーにする',
        tone: 'primary' as const,
      };
    }
    return {
      title: `${target}を${childName}の担当から外しますか？`,
      message: 'そのコーチの担当一覧から、このお子さまが消えます。記録は残り、もう一度担当に追加すれば戻せます。操作は記録に残ります。',
      confirmLabel: '担当から外す',
      tone: 'danger' as const,
    };
  })() : null;

  // 同じお名前の登録（重複）を片付けるときに取り違えないよう、どの登録かを確認ダイアログにも出す。
  const identityDetail = pending?.kind === 'archive' || pending?.kind === 'delete' ? (
    <>
      <p>会員番号：{child.memberNumber}</p>
      <p>オーナー：{owner ? coachLabel(ownerCoach) : 'なし'}</p>
      <p>登録日：{formatJapaneseDate(child.createdAt.slice(0, 10))}</p>
      {pending.kind === 'delete' && draft ? <p><strong>入力中の第{draft.seqNo}回アセスメントも消えます。</strong></p> : null}
      {pending.kind === 'delete' && child.driveFolderUrl ? (
        <p>Googleドライブのこのお子さまのフォルダもゴミ箱へ移します。残したいファイルがあれば、先に別の場所へ移してください。</p>
      ) : null}
    </>
  ) : null;

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '管理', to: childrenListPath() }, { label: childName }]} />
      <main className={styles.page}>
        <div className={adminStyles.adminInner}>
          <header className={styles.hubHeader}>
            <div className={styles.childHero}>
              <span className={styles.childFace} aria-hidden="true">{child.name.charAt(0)}</span>
              <div>
                <p className={adminStyles.adminEyebrow}>管理者・{myLink ? '担当しています' : '閲覧のみ'}</p>
                <div className={styles.titleWithId}>
                  <h1>{childName}</h1>
                  <ChildMemberNumber memberNumber={child.memberNumber} className={styles.headingMemberNumber} />
                </div>
                <p>{child.grade.name}（{child.grade.ageHint}）・入会 {formatJapaneseMonth(child.joinedMonth)}</p>
                <ChildStatusBadge state={child.state} />
              </div>
            </div>
            <div className={styles.headerActions}>
              {myLink ? (
                <Link className={styles.primaryButton} to={`/children/${child.id}`}>子どもページを開く</Link>
              ) : me ? (
                <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => setPending({ kind: 'add', coachId: me.id })}>
                  自分を担当に追加
                </button>
              ) : null}
              {latestReport ? <Link className={styles.textLink} to={`/reports/${latestReport.id}`}>最新のレポート</Link> : null}
              {/* 担当していなくても開ける。開くたびにフォルダをそろえる画面を通す。 */}
              {me?.driveEnabled ? <a className={styles.textLink} href={`/children/${child.id}/drive`} target="_blank" rel="noopener noreferrer">Googleドライブのフォルダ</a> : null}
            </div>
          </header>

          {/* 確認ダイアログの中で起きた失敗はダイアログに出すので、ここには出さない。 */}
          {actionError && !pending ? <div className={styles.inlineError} role="alert">{actionError}</div> : null}

          <div className={styles.hubColumns}>
            <div>
              <section className={styles.panel} aria-labelledby="coaches-title">
                <div className={styles.sectionHeader}>
                  <div>
                    <h2 id="coaches-title">担当しているコーチ</h2>
                    <p className={styles.muted}>オーナーに連絡がつかなくても、ここから担当を付け外しできます</p>
                  </div>
                </div>
                {!owner ? <p className={adminStyles.notice}>オーナーがいません。下の一覧からオーナーにするコーチを選んでください。</p> : null}
                {ownerCoach && isInactiveCoach(ownerCoach) ? (
                  <p className={adminStyles.notice}>
                    オーナーの{coachLabel(ownerCoach)}は{INACTIVE_COACH_DAYS}日以上このツールを使っていません。退職などで連絡がつかない場合は、ほかのコーチへオーナーを移してください。
                  </p>
                ) : null}
                <table className={adminStyles.coachTable}>
                  <thead>
                    <tr>
                      <th scope="col">コーチ</th>
                      <th scope="col">役割</th>
                      <th scope="col">担当になった日</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {child.coaches.map((link) => {
                      const coach = coachById.get(link.coachId);
                      return (
                        <tr key={link.coachId}>
                          <td>
                            <strong>{coachLabel(coach)}</strong>{link.coachId === me?.id ? '（自分）' : ''}
                            {coach ? <span className={adminStyles.cellSub}>{coach.email}</span> : null}
                          </td>
                          <td>{link.role === 'owner' ? 'オーナー' : 'メンバー'}</td>
                          <td>{formatJapaneseDate(link.linkedAt.slice(0, 10))}</td>
                          <td>
                            {link.role === 'member' ? (
                              <div className={adminStyles.rowActions}>
                                <button type="button" disabled={busy || !coach?.displayName} onClick={() => setPending({ kind: 'owner', coachId: link.coachId })}>
                                  オーナーにする
                                </button>
                                <button className={adminStyles.removeButton} type="button" disabled={busy} onClick={() => setPending({ kind: 'remove', coachId: link.coachId })}>
                                  担当から外す
                                </button>
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <form className={adminStyles.addCoachForm} onSubmit={submitAdd}>
                  <label id="add-coach-label" htmlFor="add-coach">ほかのコーチを担当にする</label>
                  <CoachCombobox
                    id="add-coach"
                    coaches={candidates}
                    value={selectedCoachId || null}
                    selected={selectedCoachId ? coachById.get(selectedCoachId) : undefined}
                    onChange={(coachId) => setSelectedCoachId(coachId ?? '')}
                    disabled={busy}
                    describe={(coach) => `担当 ${formatCount(coach.activeChildren)}名`}
                    unavailableMessage={directory.error}
                  />
                  <div className={adminStyles.addCoachButtons}>
                    <button type="submit" disabled={busy || !selectedCoachId}>担当（メンバー）に追加</button>
                    <button type="button" disabled={busy || !selectedCoachId} onClick={() => setPending({ kind: 'owner', coachId: selectedCoachId })}>オーナーにする</button>
                  </div>
                  <p className={styles.muted}>選べるのは、このツールに一度ログインして表示名を登録したコーチです。</p>
                </form>
              </section>

              <section className={styles.panel} aria-labelledby="history-title">
                <div className={styles.sectionHeader}>
                  <div><h2 id="history-title">アセスメントの履歴</h2><p className={styles.muted}>レポートは閲覧だけできます</p></div>
                </div>
                {child.assessments.length ? (
                  <ol className={adminStyles.historyList}>
                    {child.assessments.map((assessment) => (
                      <li key={assessment.id}>
                        <div>
                          <div className={adminStyles.historyTitle}>
                            <strong>第{assessment.seqNo}回</strong>
                            <span>{formatJapaneseDate(assessment.assessedOn)}</span>
                            <span className={assessment.status === 'draft' ? styles.badgeDraft : assessment.hasUnreportedChanges ? styles.badgeChanged : styles.badgeDone}>
                              {assessment.status === 'draft' ? '入力中' : assessment.hasUnreportedChanges ? 'レポート未反映' : '完了'}
                            </span>
                          </div>
                          <span className={adminStyles.cellSub}>
                            {assessment.status === 'draft' ? '始めたコーチ' : '担当'}：{coachLabel(coachById.get(assessment.coachId))}
                          </span>
                        </div>
                        {assessment.reportAvailable ? <Link to={`/reports/${assessment.id}`}>レポート</Link> : null}
                      </li>
                    ))}
                  </ol>
                ) : <p className={styles.muted}>まだアセスメントはありません。</p>}
              </section>
            </div>

            <div>
              <section className={styles.panel} aria-labelledby="share-title">
                <div className={styles.sectionHeader}>
                  <div><h2 id="share-title">共有コード</h2><p className={styles.muted}>コーチに伝えると、担当一覧の「共有コードで取り込む」から取り込めます</p></div>
                </div>
                <div className={styles.codeList}>
                  <CopyCode code={child.shareCode} label="担当に追加するコード" description="取り込んだコーチも記録とレポートを編集できます。" />
                  <CopyCode code={child.ownerShareCode} label="オーナーを移すコード" description="使った相手が新しいオーナーになります。引き継ぎ時以外は共有しないでください。" sensitive />
                </div>
                {child.archivedAt ? <p className={adminStyles.notice}>アーカイブ中のお子さまは共有コードで取り込めません。左の「担当しているコーチ」から直接追加してください。</p> : null}
              </section>

              <section className={styles.panel} aria-labelledby="profile-title">
                <div className={styles.sectionHeader}>
                  <div><h2 id="profile-title">登録情報</h2>{child.archivedAt ? <p className={styles.muted}>アーカイブ中は直せません</p> : null}</div>
                  {!child.archivedAt && !editingProfile ? <button className={styles.compactButton} type="button" disabled={busy} onClick={() => { setProfileError(null); setEditingProfile(true); }}>編集</button> : null}
                </div>
                {editingProfile ? (
                  <ChildProfileForm
                    child={child}
                    busy={busy}
                    error={profileError}
                    onInvalid={setProfileError}
                    onSave={(values) => void saveProfile(values)}
                    onCancel={() => setEditingProfile(false)}
                  />
                ) : <dl className={styles.profileSummary}>
                  <div><dt>お名前</dt><dd>{childName}</dd></div>
                  <div>
                    <dt>会員番号</dt>
                    <dd>
                      {child.memberNumber}
                      {child.memberNumber === MEMBER_NUMBER_PLACEHOLDER && !child.archivedAt
                        ? <small className={styles.memberNumberNote}>仮の番号です。「編集」から予約システムの会員番号に直してください。</small>
                        : null}
                    </dd>
                  </div>
                  <div><dt>性別</dt><dd>{genderLabel(child.gender)}</dd></div>
                  <div><dt>現在の学年</dt><dd>{child.grade.name}（{child.grade.ageHint}）</dd></div>
                  <div><dt>入会月</dt><dd>{formatJapaneseMonth(child.joinedMonth)}</dd></div>
                  <div><dt>4・5種目目</dt><dd>{child.extUnlocked ? '開放済み' : '未開放'}</dd></div>
                  <div><dt>登録日</dt><dd>{formatJapaneseDate(child.createdAt.slice(0, 10))}</dd></div>
                  {/* createdBy は登録時のオーナー。代理登録・一括登録では本人が登録していないので、コーチ名を出さない。 */}
                  <div><dt>登録した人</dt><dd>{registeredByAdmin ? '管理者' : coachLabel(coachById.get(child.createdBy))}</dd></div>
                  {child.archivedAt ? <div><dt>アーカイブ</dt><dd>{formatJapaneseDate(child.archivedAt.slice(0, 10))}</dd></div> : null}
                </dl>}
              </section>

              <section className={styles.panel} aria-labelledby="removal-title">
                <div className={styles.sectionHeader}>
                  <div><h2 id="removal-title">アーカイブ・削除</h2><p className={styles.muted}>退会したお子さまはアーカイブします。記録は残り、いつでも復元できます</p></div>
                </div>
                <div className={styles.managementActions}>
                  {child.archivedAt
                    ? <button className={styles.secondaryButton} type="button" disabled={busy} onClick={() => setPending({ kind: 'unarchive' })}>アーカイブから復元</button>
                    : <button className={styles.dangerButton} type="button" disabled={busy} onClick={() => setPending({ kind: 'archive' })}>退会としてアーカイブ</button>}
                  {latestReport
                    ? <p className={styles.muted}>レポートを作成したお子さまは削除できません。</p>
                    : <button className={styles.dangerButton} type="button" disabled={busy} onClick={() => setPending({ kind: 'delete' })}>登録を完全に削除</button>}
                </div>
              </section>

              <section className={styles.panel} aria-labelledby="audit-title">
                <div className={styles.sectionHeader}>
                  <div><h2 id="audit-title">管理者による操作の記録</h2><p className={styles.muted}>登録・登録情報の修正・担当の付け外し・アーカイブと復元を残しています</p></div>
                </div>
                {child.auditLogs.length ? (
                  <ol className={adminStyles.auditList}>
                    {child.auditLogs.map((log) => (
                      <li key={log.id}>
                        <time dateTime={log.createdAt}>{formatJapaneseDateTime(log.createdAt)}・{coachLabel(coachById.get(log.actorCoachId))}</time>
                        {auditMessage(log, coachById)}
                      </li>
                    ))}
                  </ol>
                ) : <p className={styles.muted}>まだ操作はありません。</p>}
              </section>
            </div>
          </div>
        </div>
      </main>
      <ConfirmDialog
        open={pending !== null}
        title={confirmation?.title ?? ''}
        message={confirmation?.message ?? ''}
        confirmLabel={confirmation?.confirmLabel ?? ''}
        tone={confirmation?.tone ?? 'primary'}
        detail={identityDetail}
        busy={busy}
        error={actionError}
        onCancel={() => {
          setPending(null);
          setActionError(null);
        }}
        onConfirm={() => {
          if (pending) void runAction(pending);
        }}
      />
    </div>
  );
}
