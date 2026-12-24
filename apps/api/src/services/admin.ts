import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { ulid } from 'ulid';

import {
  ADMIN_CHILDREN_PAGE_SIZE,
  ADMIN_SHARE_CODE_SEARCH_MIN_LENGTH,
  formatShareCode,
  lastDueAssessedOn,
  MAX_ACTIVE_CHILDREN_PER_COACH,
  normalizeMemberNumber,
  normalizeShareCode,
  scheduleStateOf,
  todayInJst,
  type AdminAuditAction,
  type AdminChildCreateRequest,
  type AdminChild,
  type AdminChildDetail,
  type AdminChildrenQuery,
  type AdminChildrenResponse,
  type AdminCoach,
  type AdminCoachSummary,
  type AssessmentProgress,
  type ChildPatchRequest,
  type ChildScheduleState,
  type Honorific,
} from '@papamo/shared';

import { dbFor } from '../db/client';
import { isUniqueConstraintError } from '../db/errors';
import { adminAuditLogs, assessments, childCoaches, children, coaches, reports } from '../db/schema';
import type { Env } from '../env';
import { assertCanTakeChild, assessmentProgressFrom, ChildLimitError, createChild, ownerTransferStatements, patchChildStatement } from './children';
import { gradeOf } from './child-row';
import { driveFolderUrl } from './google-drive';

/**
 * 管理画面（/admin）。管理者はすべてのお子さまを見られ、登録情報の修正・担当の付け外し・アーカイブと復元・削除ができる（AGENTS.md §2.2）。
 * アセスメントの入力やレポートの更新はしない。直すときは自分を担当に追加してから、通常の画面で行う。
 */

type AdminErrorCode = 'not_found' | 'conflict';

const ERROR_STATUS: Record<AdminErrorCode, 404 | 409> = { not_found: 404, conflict: 409 };

export class AdminServiceError extends Error {
  constructor(readonly code: AdminErrorCode, message: string) {
    super(message);
    this.name = 'AdminServiceError';
  }

  get status() {
    return ERROR_STATUS[this.code];
  }
}

type ChildRow = typeof children.$inferSelect;
type LinkRow = { childId: string; coachId: string; role: string; createdAt: string };

function adminCoachOf(row: typeof coaches.$inferSelect): AdminCoach {
  return {
    id: row.id,
    displayName: row.displayName,
    email: row.email,
    // 認証のたびに upsert で更新されるので、最後にこのツールを使った日時として読める。
    lastSeenAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

/** D1 のバインド変数の上限（100）に収まるよう、IN に並べる ID をこの数ずつに分けて読む。 */
const IN_CHUNK_SIZE = 90;

async function coachesByIds(env: Env, ids: Iterable<string>): Promise<AdminCoach[]> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let start = 0; start < unique.length; start += IN_CHUNK_SIZE) chunks.push(unique.slice(start, start + IN_CHUNK_SIZE));
  const db = dbFor(env);
  const rows = await Promise.all(chunks.map((chunk) => db.select().from(coaches).where(inArray(coaches.id, chunk)).all()));
  return rows.flat().map(adminCoachOf);
}

/** オーナーを先頭に、あとは担当になった順。 */
function linksOf(rows: LinkRow[]): AdminChild['coaches'] {
  return [...rows]
    .sort((first, second) => (first.role === 'owner' ? -1 : 0) - (second.role === 'owner' ? -1 : 0)
      || first.createdAt.localeCompare(second.createdAt))
    .map((row) => ({ coachId: row.coachId, role: row.role as 'owner' | 'member', linkedAt: row.createdAt }));
}

type ListedAssessment = Pick<AssessmentProgress, 'status' | 'assessedOn'> & { id: string; seqNo: number; coachId: string };

function adminChildOf(row: ChildRow, links: LinkRow[], assessmentsForChild: ListedAssessment[], today: string): AdminChild {
  const draft = assessmentsForChild.find((assessment) => assessment.status === 'draft');
  const latestCompleted = assessmentsForChild
    .filter((assessment) => assessment.status === 'done')
    .sort((first, second) => second.seqNo - first.seqNo)[0];
  return {
    id: row.id,
    name: row.name,
    honorific: row.honorific as Honorific,
    memberNumber: row.memberNumber,
    gradeCode: row.gradeCode as AdminChild['gradeCode'],
    grade: gradeOf(row, today),
    joinedMonth: row.joinedMonth,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    shareCode: formatShareCode(row.shareCode),
    ownerShareCode: formatShareCode(row.ownerShareCode),
    coaches: linksOf(links),
    state: scheduleStateOf({ archivedAt: row.archivedAt, assessments: assessmentsForChild }, today),
    latestCompleted: latestCompleted
      ? { id: latestCompleted.id, seqNo: latestCompleted.seqNo, assessedOn: latestCompleted.assessedOn, coachId: latestCompleted.coachId }
      : null,
    draft: draft ? { id: draft.id, seqNo: draft.seqNo } : null,
  };
}

/** LIKE の % と _ を文字として探す（ESCAPE '\' と組で使う）。 */
function likeContains(target: SQLWrapper, value: string): SQL {
  const pattern = `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
  return sql`${target} LIKE ${pattern} ESCAPE '\\'`;
}

/**
 * 一覧の検索。お名前・会員番号・共有コード・担当コーチの名前とメールのどれかに当たれば出す。
 * 会員番号は担当一覧のしぼり込み（matchesMemberNumber）と同じく一部一致で、兄弟で同じ番号なら全員が当たる。
 */
function searchCondition(keyword: string): SQL | undefined {
  if (!keyword) return undefined;
  const conditions: SQL[] = [likeContains(children.name, keyword)];
  const memberNumber = normalizeMemberNumber(keyword);
  if (memberNumber) conditions.push(likeContains(children.memberNumber, memberNumber));
  const code = normalizeShareCode(keyword);
  if (code.length >= ADMIN_SHARE_CODE_SEARCH_MIN_LENGTH) {
    conditions.push(likeContains(children.shareCode, code), likeContains(children.ownerShareCode, code));
  }
  // 画面のコーチ名は「さとうコーチ」の形なので、「コーチ」まで打っても当たるようにする。
  conditions.push(sql`EXISTS (
    SELECT 1 FROM ${childCoaches} AS link JOIN ${coaches} AS coach ON coach.id = link.coach_id
    WHERE link.child_id = ${children.id}
      AND (${likeContains(sql`coach.display_name || 'コーチ'`, keyword)} OR ${likeContains(sql`coach.email`, keyword)})
  )`);
  return or(...conditions);
}

function coachCondition({ coach, role }: AdminChildrenQuery): SQL | undefined {
  if (!coach) return undefined;
  const ownerOnly = role === 'owner' ? sql` AND link.role = 'owner'` : sql``;
  return sql`EXISTS (
    SELECT 1 FROM ${childCoaches} AS link WHERE link.child_id = ${children.id} AND link.coach_id = ${coach}${ownerOnly}
  )`;
}

/**
 * 検索・コーチの条件に合うお子さまと、状態の判定に要る値（直近の完了回の実施日）。
 * 担当一覧と同じく、完了回の実施日はレポートに反映した入力のものを使う。
 */
function listedChildren(env: Env, query: AdminChildrenQuery) {
  // 選ぶ列の中では drizzle が列名を表の名前なしで書くため、内側の問い合わせ（別の表にも id がある）では表の名前を付ける。
  const childId = sql`${children}.${sql.identifier('id')}`;
  return dbFor(env).select({
    id: children.id,
    name: children.name,
    createdAt: children.createdAt,
    archived: sql<number>`(${children.archivedAt} IS NOT NULL)`.as('archived'),
    latestOn: sql<string | null>`(
      SELECT coalesce(json_extract(report.assessment_input, '$.assessedOn'), done.assessed_on)
      FROM ${assessments} AS done LEFT JOIN ${reports} AS report ON report.assessment_id = done.id
      WHERE done.child_id = ${childId} AND done.status = 'done'
      ORDER BY done.seq_no DESC LIMIT 1
    )`.as('latest_on'),
  }).from(children).where(and(searchCondition(query.q), coachCondition(query))).as('listed');
}

type ListedChildren = ReturnType<typeof listedChildren>;
type StateKey = ChildScheduleState['key'];

/**
 * 一覧の状態（scheduleStateOf と同じ判定。入力中の回は数えない）を SQL で出す。次回予定日（月末を切り詰めた3か月後）は SQL で求めず、
 * 「次回が近い」になる実施日の上限（lastDueAssessedOn）との比較で済ませる。
 */
function stateKeyOf(listed: ListedChildren, today: string) {
  return sql<StateKey | null>`CASE
    WHEN ${listed.archived} THEN NULL
    WHEN ${listed.latestOn} IS NULL THEN 'first'
    WHEN ${listed.latestOn} <= ${lastDueAssessedOn(today)} THEN 'due'
    ELSE 'ok'
  END`;
}

/**
 * 並び。ページに分けても順番がぶれないよう、最後は ID で決める。
 * 「対応が必要な順」は 次回が近い（超過が大きい順）→ 初回未実施 → 予定どおり → アーカイブ中（担当一覧から「入力中」を除いた順）。
 * 名前は DB の文字コード順（ひらがな・カタカナは五十音に近い）。
 */
function orderOf(listed: ListedChildren, stateKey: SQL, sort: AdminChildrenQuery['sort']): SQL[] {
  if (sort === 'name') return [asc(listed.name), asc(listed.id)];
  if (sort === 'created') return [desc(listed.createdAt), asc(listed.id)];
  return [
    sql`CASE ${stateKey} WHEN 'due' THEN 0 WHEN 'first' THEN 1 WHEN 'ok' THEN 2 ELSE 3 END`,
    sql`CASE WHEN ${stateKey} = 'due' THEN ${listed.latestOn} END`,
    asc(listed.name),
    asc(listed.id),
  ];
}

type AdminChildCounts = AdminChildrenResponse['counts'];

function totalOf(counts: AdminChildCounts, { scope, state }: AdminChildrenQuery) {
  const scoped = scope === 'active' ? counts.active : scope === 'archived' ? counts.archived : counts.active + counts.archived;
  if (state === 'all') return scoped;
  // 状態があるのは在籍中のお子さまだけ。
  return scope === 'archived' ? 0 : counts.states[state];
}

/** ページに出すお子さまの担当・入力中の回・直近の完了回を読み、ids の順に並べる。 */
async function adminChildrenByIds(env: Env, ids: string[], today: string) {
  if (ids.length === 0) return { children: [] as AdminChild[], coachIds: new Set<string>() };
  const db = dbFor(env);
  const [childRows, linkRows, assessmentRows] = await Promise.all([
    db.select().from(children).where(inArray(children.id, ids)).all(),
    db.select().from(childCoaches).where(inArray(childCoaches.childId, ids)).all(),
    // 表に出すのは「入力中の回」と「直近の完了回」（状態の判定に要るのは後者の実施日）だけなので、それ以外の回と入力の本文は読まない。
    db
      .select({
        id: assessments.id,
        childId: assessments.childId,
        seqNo: assessments.seqNo,
        status: assessments.status,
        coachId: assessments.coachId,
        assessedOn: sql<string>`coalesce(json_extract(${reports.assessmentInput}, '$.assessedOn'), ${assessments.assessedOn})`,
      })
      .from(assessments)
      .leftJoin(reports, eq(reports.assessmentId, assessments.id))
      .where(and(
        inArray(assessments.childId, ids),
        or(
          eq(assessments.status, 'draft'),
          eq(
            assessments.seqNo,
            sql`(SELECT MAX(latest.seq_no) FROM ${assessments} AS latest
                 WHERE latest.child_id = ${assessments.childId} AND latest.status = 'done')`,
          ),
        ),
      ))
      .all(),
  ]);

  const linksByChild = new Map<string, LinkRow[]>();
  for (const link of linkRows) {
    linksByChild.set(link.childId, [...(linksByChild.get(link.childId) ?? []), link]);
  }
  const assessmentsByChild = new Map<string, ListedAssessment[]>();
  for (const row of assessmentRows) {
    const listed: ListedAssessment = {
      id: row.id,
      seqNo: row.seqNo,
      coachId: row.coachId,
      status: row.status as 'draft' | 'done',
      assessedOn: row.assessedOn,
    };
    assessmentsByChild.set(row.childId, [...(assessmentsByChild.get(row.childId) ?? []), listed]);
  }

  const rowById = new Map(childRows.map((row) => [row.id, row]));
  const list = ids.flatMap((id) => {
    const row = rowById.get(id);
    return row ? [adminChildOf(row, linksByChild.get(id) ?? [], assessmentsByChild.get(id) ?? [], today)] : [];
  });
  const coachIds = new Set(list.flatMap((child) => [
    ...child.coaches.map((link) => link.coachId),
    ...(child.latestCompleted ? [child.latestCompleted.coachId] : []),
  ]));
  return { children: list, coachIds };
}

/**
 * すべてのお子さま（アーカイブ中を含む）から、条件に合う1ページ分を返す。
 * お子さまが数千〜1万名になっても軽いよう、検索・状態の絞り込み・並べ替え・ページ分けは DB で行い、
 * 担当・回の詳細はページに出す分だけ読む。
 */
export async function listAdminChildren(env: Env, query: AdminChildrenQuery): Promise<AdminChildrenResponse> {
  const db = dbFor(env);
  const today = todayInJst();
  const listed = listedChildren(env, query);
  const stateKey = stateKeyOf(listed, today);

  const countRows = await db
    .select({ archived: listed.archived, state: stateKey, count: sql<number>`count(*)` })
    .from(listed)
    .groupBy(sql`${listed.archived}`, stateKey)
    .all();
  const counts: AdminChildCounts = { active: 0, archived: 0, states: { first: 0, due: 0, ok: 0 } };
  for (const row of countRows) {
    if (row.archived) {
      counts.archived += row.count;
      continue;
    }
    counts.active += row.count;
    if (row.state) counts.states[row.state] += row.count;
  }

  const total = totalOf(counts, query);
  const pageSize = ADMIN_CHILDREN_PAGE_SIZE;
  // 条件を変えてページが減ったときは、空のページではなく最後のページを返す。
  const page = Math.min(query.page, Math.max(1, Math.ceil(total / pageSize)));
  const scopeCondition = query.scope === 'active' ? sql`NOT ${listed.archived}`
    : query.scope === 'archived' ? sql`${listed.archived}`
      : undefined;
  const stateCondition = query.state === 'all' ? undefined : sql`${stateKey} = ${query.state}`;
  const pageRows = total === 0 ? [] : await db
    .select({ id: listed.id })
    .from(listed)
    .where(and(scopeCondition, stateCondition))
    .orderBy(...orderOf(listed, stateKey, query.sort))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all();

  const { children: list, coachIds } = await adminChildrenByIds(env, pageRows.map((row) => row.id), today);
  return { children: list, coaches: await coachesByIds(env, coachIds), page, pageSize, total, counts };
}

/** すべてのコーチと、担当しているお子さまの人数（アーカイブ中を除く。100名の上限と同じ数え方）。 */
export async function listAdminCoaches(env: Env): Promise<AdminCoachSummary[]> {
  const rows = await dbFor(env)
    .select({
      coach: coaches,
      activeChildren: sql<number>`count(${children.id})`,
      ownedChildren: sql<number>`count(CASE WHEN ${childCoaches.role} = 'owner' THEN ${children.id} END)`,
    })
    .from(coaches)
    .leftJoin(childCoaches, eq(childCoaches.coachId, coaches.id))
    .leftJoin(children, and(eq(children.id, childCoaches.childId), isNull(children.archivedAt)))
    .groupBy(coaches.id)
    .orderBy(asc(coaches.displayName), asc(coaches.email))
    .all();
  return rows.map(({ coach, activeChildren, ownedChildren }) => ({ ...adminCoachOf(coach), activeChildren, ownedChildren }));
}

/** お子さまに関わったコーチ（担当・各回・登録・操作の記録）。全コーチは数百名になるので、詳細には載せない。 */
function relatedCoaches(env: Env, child: ChildRow) {
  return dbFor(env).select().from(coaches).where(or(
    eq(coaches.id, child.createdBy),
    sql`${coaches.id} IN (SELECT coach_id FROM ${childCoaches} WHERE child_id = ${child.id})`,
    sql`${coaches.id} IN (SELECT coach_id FROM ${assessments} WHERE child_id = ${child.id})`,
    sql`${coaches.id} IN (
      SELECT actor_coach_id FROM ${adminAuditLogs} WHERE child_id = ${child.id}
      UNION SELECT target_coach_id FROM ${adminAuditLogs} WHERE child_id = ${child.id}
      UNION SELECT previous_owner_id FROM ${adminAuditLogs} WHERE child_id = ${child.id}
    )`,
  )).all();
}

export async function getAdminChild(env: Env, childId: string): Promise<{ child: AdminChildDetail; coaches: AdminCoach[] }> {
  const db = dbFor(env);
  const child = await db.select().from(children).where(eq(children.id, childId)).get();
  if (!child) throw new AdminServiceError('not_found', 'お子さまが見つかりません。');
  const today = todayInJst();
  const [linkRows, assessmentRows, auditRows, coachList] = await Promise.all([
    db.select().from(childCoaches).where(eq(childCoaches.childId, childId)).all(),
    db
      .select({ assessment: assessments, reportInput: reports.assessmentInput, reportId: reports.id })
      .from(assessments)
      .leftJoin(reports, eq(reports.assessmentId, assessments.id))
      .where(eq(assessments.childId, childId))
      .orderBy(desc(assessments.seqNo))
      .all(),
    db.select().from(adminAuditLogs).where(eq(adminAuditLogs.childId, childId))
      .orderBy(desc(adminAuditLogs.createdAt), desc(adminAuditLogs.id)).all(),
    relatedCoaches(env, child),
  ]);

  const progresses = assessmentRows.map(({ assessment, reportInput }) => ({
    ...assessmentProgressFrom(assessment, reportInput),
    coachId: assessment.coachId,
  }));
  const base = adminChildOf(child, linkRows, progresses, today);
  return {
    child: {
      ...base,
      gender: child.gender as AdminChildDetail['gender'],
      extUnlocked: child.extUnlocked,
      createdBy: child.createdBy,
      driveFolderUrl: child.driveFolderId ? driveFolderUrl(child.driveFolderId) : null,
      assessments: assessmentRows.map(({ assessment, reportId }, index) => ({
        id: assessment.id,
        seqNo: assessment.seqNo,
        status: assessment.status as 'draft' | 'done',
        assessedOn: progresses[index]!.assessedOn,
        coachId: assessment.coachId,
        completedAt: assessment.completedAt,
        reportAvailable: reportId !== null,
        hasUnreportedChanges: progresses[index]!.hasUnreportedChanges,
      })),
      auditLogs: auditRows.map((row) => ({
        id: row.id,
        action: row.action as AdminAuditAction,
        actorCoachId: row.actorCoachId,
        targetCoachId: row.targetCoachId,
        previousOwnerId: row.previousOwnerId,
        createdAt: row.createdAt,
      })),
    },
    coaches: coachList.map(adminCoachOf),
  };
}

export async function childOrThrow(env: Env, childId: string) {
  const child = await dbFor(env).select().from(children).where(eq(children.id, childId)).get();
  if (!child) throw new AdminServiceError('not_found', 'お子さまが見つかりません。');
  return child;
}

/** 担当にできるのは、このツールに一度ログインして表示名を登録したコーチだけ（担当一覧を開けるため）。 */
async function assignableCoachOrThrow(env: Env, coachId: string) {
  const coach = await dbFor(env).select().from(coaches).where(eq(coaches.id, coachId)).get();
  if (!coach?.displayName) {
    throw new AdminServiceError('not_found', 'そのコーチは見つかりません。一度このツールにログインして、表示名を登録してもらってください。');
  }
  return coach;
}

async function linkOf(env: Env, childId: string, coachId: string) {
  return dbFor(env).select().from(childCoaches).where(
    and(eq(childCoaches.childId, childId), eq(childCoaches.coachId, coachId)),
  ).get();
}

/**
 * 担当が増えるときは100名の上限を確かめる。アーカイブ中のお子さまは人数に数えないので確かめない
 * （共有コードでは取り込めないアーカイブ中のお子さまも、管理者なら引き継げる）。
 */
async function assertCanTake(env: Env, child: ChildRow, coachId: string) {
  if (child.archivedAt) return;
  try {
    await assertCanTakeChild(env, coachId);
  } catch (caught) {
    if (caught instanceof ChildLimitError) throw new AdminServiceError('conflict', caught.message);
    throw caught;
  }
}

function auditLog(
  env: Env,
  input: { childId: string; actorCoachId: string; action: AdminAuditAction; targetCoachId: string; previousOwnerId?: string | null },
  now: string,
) {
  return dbFor(env).insert(adminAuditLogs).values({
    id: ulid(),
    childId: input.childId,
    actorCoachId: input.actorCoachId,
    action: input.action,
    targetCoachId: input.targetCoachId,
    previousOwnerId: input.previousOwnerId ?? null,
    createdAt: now,
  });
}

/**
 * 管理者が、ほかのコーチをオーナーにしてお子さまを登録する（AGENTS.md §2.2）。操作は記録に残す。
 * 登録した管理者は担当に入らない（直すときは管理画面で自分を担当に追加する）。
 */
export async function createChildByAdmin(env: Env, actorCoachId: string, input: AdminChildCreateRequest) {
  const { ownerCoachId, ...childInput } = input;
  await assignableCoachOrThrow(env, ownerCoachId);
  try {
    return await createChild(env, ownerCoachId, childInput, actorCoachId);
  } catch (caught) {
    // 上限に当たったのは登録した管理者ではなく、オーナーにするコーチ。
    if (caught instanceof ChildLimitError) {
      throw new AdminServiceError('conflict', `そのコーチはすでに${MAX_ACTIVE_CHILDREN_PER_COACH}名のお子さまを担当しています。別のコーチを選ぶか、退会したお子さまをアーカイブしてもらってください。`);
    }
    throw caught;
  }
}

const ALREADY_LINKED_MESSAGE = 'そのコーチはすでに担当しています。';

export async function addMemberByAdmin(env: Env, actorCoachId: string, childId: string, coachId: string) {
  const child = await childOrThrow(env, childId);
  await assignableCoachOrThrow(env, coachId);
  if (await linkOf(env, childId, coachId)) throw new AdminServiceError('conflict', ALREADY_LINKED_MESSAGE);
  await assertCanTake(env, child, coachId);
  const db = dbFor(env);
  const now = new Date().toISOString();
  try {
    await db.batch([
      db.insert(childCoaches).values({ childId, coachId, role: 'member', createdAt: now }),
      auditLog(env, { childId, actorCoachId, action: 'add_member', targetCoachId: coachId }, now),
    ]);
  } catch (caught) {
    if (isUniqueConstraintError(caught)) throw new AdminServiceError('conflict', ALREADY_LINKED_MESSAGE);
    throw caught;
  }
}

/**
 * オーナーを移す。共有コードでの移譲と同じく、元のオーナーはメンバーになり、オーナーを移すコードは作り直す。
 * 元のオーナーが lesson-admin で削除されていても移せる（docs/coach-offboarding.md）。
 */
export async function transferOwnerByAdmin(env: Env, actorCoachId: string, childId: string, coachId: string) {
  const child = await childOrThrow(env, childId);
  await assignableCoachOrThrow(env, coachId);
  const existing = await linkOf(env, childId, coachId);
  if (existing?.role === 'owner') throw new AdminServiceError('conflict', 'そのコーチはすでにオーナーです。');
  if (!existing) await assertCanTake(env, child, coachId);
  const db = dbFor(env);
  const currentOwner = await db.select({ coachId: childCoaches.coachId }).from(childCoaches).where(
    and(eq(childCoaches.childId, childId), eq(childCoaches.role, 'owner')),
  ).get();
  const now = new Date().toISOString();
  try {
    await db.batch([
      ...ownerTransferStatements(env, childId, coachId, Boolean(existing), now),
      auditLog(env, {
        childId,
        actorCoachId,
        action: 'transfer_owner',
        targetCoachId: coachId,
        previousOwnerId: currentOwner?.coachId ?? null,
      }, now),
    ]);
  } catch (caught) {
    // 同時に移した・取り込んだなどで、担当の行が先に変わっていた。
    if (isUniqueConstraintError(caught)) throw new AdminServiceError('conflict', '担当が同時に変更されました。画面を読み込み直してください。');
    throw caught;
  }
}

/** 担当から外す。オーナーは外せない（誰も管理できなくなるため。先にオーナーを移す）。 */
export async function removeMemberByAdmin(env: Env, actorCoachId: string, childId: string, coachId: string) {
  await childOrThrow(env, childId);
  const existing = await linkOf(env, childId, coachId);
  if (!existing) throw new AdminServiceError('not_found', 'そのコーチはこのお子さまを担当していません。');
  if (existing.role === 'owner') {
    throw new AdminServiceError('conflict', 'オーナーは担当から外せません。先にほかのコーチへオーナーを移してください。');
  }
  const db = dbFor(env);
  const now = new Date().toISOString();
  const stillMember = and(
    eq(childCoaches.childId, childId),
    eq(childCoaches.coachId, coachId),
    eq(childCoaches.role, 'member'),
  );
  // 確かめてから消すまでの間にオーナーへ変わっていたら、消さず記録もしない。
  // 記録を先に「まだメンバーなら」の条件付きで書き、同じ条件で消す（batch は1つのトランザクション）。
  const [, removed] = await db.batch([
    db.insert(adminAuditLogs).select(
      db.select({
        id: sql<string>`${ulid()}`.as('id'),
        childId: sql<string>`${childId}`.as('child_id'),
        actorCoachId: sql<string>`${actorCoachId}`.as('actor_coach_id'),
        action: sql<string>`'remove_member'`.as('action'),
        targetCoachId: sql<string>`${coachId}`.as('target_coach_id'),
        previousOwnerId: sql<string | null>`NULL`.as('previous_owner_id'),
        createdAt: sql<string>`${now}`.as('created_at'),
      }).from(childCoaches).where(stillMember),
    ),
    db.delete(childCoaches).where(stillMember).returning({ coachId: childCoaches.coachId }),
  ]);
  if (removed.length === 0) {
    throw new AdminServiceError('conflict', 'ほかの操作で担当が変わりました。読み込み直してから操作してください。');
  }
}

/**
 * アーカイブ（退会）・復元。オーナーと担当は変えない。
 * 復元すると担当の人数が増えるので、コーチの画面からの復元と同じくオーナーの上限を確かめる。
 */
export async function setArchiveStateByAdmin(env: Env, actorCoachId: string, childId: string, archived: boolean) {
  const child = await childOrThrow(env, childId);
  const alreadyDone = () => new AdminServiceError(
    'conflict',
    archived ? 'このお子さまはすでにアーカイブされています。読み込み直してください。' : 'このお子さまはアーカイブされていません。読み込み直してください。',
  );
  if (Boolean(child.archivedAt) === archived) throw alreadyDone();
  const db = dbFor(env);
  const owner = await db.select({ coachId: childCoaches.coachId }).from(childCoaches).where(
    and(eq(childCoaches.childId, childId), eq(childCoaches.role, 'owner')),
  ).get();
  if (!archived && owner) {
    try {
      await assertCanTakeChild(env, owner.coachId);
    } catch (caught) {
      if (caught instanceof ChildLimitError) {
        throw new AdminServiceError('conflict', `オーナーのコーチがすでに${MAX_ACTIVE_CHILDREN_PER_COACH}名のお子さまを担当しているため、復元できません。先にほかのコーチへオーナーを移してください。`);
      }
      throw caught;
    }
  }
  const now = new Date().toISOString();
  // 同時に押されても記録が二重に残らないよう、記録と更新を同じ「まだ変わっていなければ」の条件で書く。
  const notYet = and(eq(children.id, childId), archived ? isNull(children.archivedAt) : isNotNull(children.archivedAt));
  const [, updated] = await db.batch([
    db.insert(adminAuditLogs).select(
      db.select({
        id: sql<string>`${ulid()}`.as('id'),
        childId: sql<string>`${childId}`.as('child_id'),
        actorCoachId: sql<string>`${actorCoachId}`.as('actor_coach_id'),
        action: sql<string>`${archived ? 'archive_child' : 'unarchive_child'}`.as('action'),
        // 相手のいない操作なので、そのときのオーナー（いなければ登録時のオーナー）を残す。
        targetCoachId: sql<string>`${owner?.coachId ?? child.createdBy}`.as('target_coach_id'),
        previousOwnerId: sql<string | null>`NULL`.as('previous_owner_id'),
        createdAt: sql<string>`${now}`.as('created_at'),
      }).from(children).where(notYet),
    ),
    db.update(children).set({ archivedAt: archived ? now : null, updatedAt: now }).where(notYet).returning({ id: children.id }),
  ]);
  if (updated.length === 0) throw alreadyDone();
}

/**
 * 登録情報（お名前・会員番号・敬称・性別・学年・入会月）を直す。できることは担当コーチの編集と同じで、アーカイブ中は直せない。
 * 直す前の行を返す（Googleドライブのフォルダ名を合わせるかどうかの判定に使う）。
 */
export async function patchChildByAdmin(env: Env, actorCoachId: string, childId: string, input: ChildPatchRequest) {
  const child = await childOrThrow(env, childId);
  if (child.archivedAt) {
    throw new AdminServiceError('conflict', 'アーカイブ中のお子さまは編集できません。先にアーカイブから復元してください。');
  }
  const { gradeCode, ...profile } = input;
  const changed = gradeCode !== undefined
    || Object.entries(profile).some(([key, value]) => value !== undefined && value !== child[key as keyof typeof profile]);
  // 何も変えずに保存したときは、記録を増やさない。
  if (!changed) return child;
  const db = dbFor(env);
  const owner = await db.select({ coachId: childCoaches.coachId }).from(childCoaches).where(
    and(eq(childCoaches.childId, childId), eq(childCoaches.role, 'owner')),
  ).get();
  await db.batch([
    patchChildStatement(env, childId, input),
    auditLog(env, { childId, actorCoachId, action: 'update_child', targetCoachId: owner?.coachId ?? child.createdBy }, new Date().toISOString()),
  ]);
  return child;
}
