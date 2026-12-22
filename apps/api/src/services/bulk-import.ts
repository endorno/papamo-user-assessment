import {
  MAX_ACTIVE_CHILDREN_PER_COACH,
  normalizeEmail,
  parseChildBulkImportCells,
  parseCoachBulkImportCells,
  type ChildBulkImportCells,
  type ChildBulkImportEntry,
  type ChildBulkImportResult,
  type CoachBulkImportCells,
  type CoachBulkImportEntry,
  type CoachBulkImportResult,
} from '@papamo/shared';
import { inArray, sql } from 'drizzle-orm';

import { dbFor } from '../db/client';
import { childCoaches, children, coaches } from '../db/schema';
import type { Env } from '../env';
import { addMemberByAdmin, AdminServiceError, createChildByAdmin } from './admin';
import { isAdminCoach } from './admin-access';
import { assertCanTakeChild, ChildLimitError } from './children';
import { isCoachEmailConflict } from './coaches';

/*
 * サービス開始時の一括登録（docs/bulk-import.md）。開発者が手元のスクリプト（apps/api/scripts/bulk-import.mjs）から
 * 保守用API で呼ぶ。お子さまは管理者の代理登録と同じ createChildByAdmin・addMemberByAdmin を通し、操作の記録
 * （create_child・add_member）を残す（AGENTS.md §2.2）。
 * 同じ CSV を何度流してもよいよう、登録済みのコーチ・お子さまは作り直さない（足りない担当だけを足す）。
 */

type CoachRow = typeof coaches.$inferSelect;

// D1 のバインド変数の上限（100）に当たらないよう、IN に並べる値を分ける。
const IN_CHUNK_SIZE = 90;

function chunksOf<T>(values: T[]): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < values.length; start += IN_CHUNK_SIZE) chunks.push(values.slice(start, start + IN_CHUNK_SIZE));
  return chunks;
}

/** 取り込みを行う管理者を確かめられなかった（リクエスト全体の誤り）。 */
export class BulkImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkImportError';
  }
}

/** その行だけの誤り。登録したあとに担当を足せなかったときは、登録したお子さまの ID と足せた人数も返す。 */
class RowError extends Error {
  constructor(message: string, readonly childId?: string, readonly addedMembers = 0) {
    super(message);
    this.name = 'RowError';
  }
}

const DUPLICATE_COACH_MESSAGE = '同じコーチの行が、この取り込みの中にほかにもあります。1行にまとめてください。';

/** 同じメールアドレスのコーチは2人にしない（AGENTS.md §2.1）。作り直したアカウントを、黙って別のコーチにしないため。 */
function emailTakenMessage(existingCoachId: string): string {
  return `このメールアドレスは、別のユーザーID（${existingCoachId}）のコーチとしてすでに登録されています。`
    + 'メニュー構築サイトでアカウントを作り直したときに起きます。docs/coach-offboarding.md の「アカウントを作り直したとき」の手順で直してから、流し直してください。';
}

const WRITING_STATUSES = new Set<CoachBulkImportResult['status']>(['new', 'named', 'renamed']);

/**
 * コーチを登録する（表示名つき。オンボーディングを出さないため）。ID はメニュー構築サイトのユーザーID なので、
 * そのコーチが初めてログインすると、この行がそのまま使われる。
 * 同じメールアドレスのコーチが別の ID ですでにいれば、作らずに誤りにする（2つ目の行を作らない）。
 * 表示名の指定があれば、登録済みのコーチ（本人が入れた表示名を含む）も指定の表示名にそろえる（管理側で一律にそろえるため。2026-12-17）。
 * 指定が無ければ変えない。ただし表示名が無いままでは担当にできないので、新しいコーチ・表示名の無いコーチでは誤りにする。
 */
export async function importCoaches(env: Env, rows: CoachBulkImportCells[], dryRun: boolean): Promise<CoachBulkImportResult[]> {
  const parsed = rows.map(parseCoachBulkImportCells);
  const entries = parsed.flatMap((result) => (result.ok ? [result.value] : []));
  const ids = [...new Set(entries.map((entry) => entry.id))];
  const db = dbFor(env);
  const existing = ids.length === 0
    ? []
    : await db.select({ id: coaches.id, displayName: coaches.displayName }).from(coaches).where(inArray(coaches.id, ids)).all();
  const displayNames = new Map(existing.map((row) => [row.id, row.displayName]));
  const byEmail = await coachesByEmails(env, entries.map((entry) => entry.email));

  const now = new Date().toISOString();
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  const results: CoachBulkImportResult[] = [];
  for (const result of parsed) {
    if (!result.ok) {
      results.push({ status: 'error', error: result.error });
      continue;
    }
    const coach = result.value;
    if (seenIds.has(coach.id) || seenEmails.has(coach.email)) {
      results.push({ status: 'error', error: DUPLICATE_COACH_MESSAGE });
      continue;
    }
    seenIds.add(coach.id);
    seenEmails.add(coach.email);
    const holder = byEmail.get(coach.email);
    if (holder && holder.id !== coach.id) {
      results.push({ status: 'error', error: emailTakenMessage(holder.id) });
      continue;
    }
    const imported = coachImportStatus(displayNames, coach);
    if (!dryRun && coach.displayName !== null && WRITING_STATUSES.has(imported.status)) {
      try {
        await saveImportedCoach(env, { id: coach.id, email: coach.email, displayName: coach.displayName }, now);
      } catch (caught) {
        // 確かめてから書くまでの間に、同じメールアドレスの別の ID でログインされたとき。
        if (!isCoachEmailConflict(caught)) throw caught;
        const taken = (await coachesByEmails(env, [coach.email])).get(coach.email);
        results.push({ status: 'error', error: emailTakenMessage(taken?.id ?? '不明') });
        continue;
      }
    }
    results.push(imported);
  }
  return results;
}

function coachImportStatus(displayNames: Map<string, string | null>, coach: CoachBulkImportEntry): CoachBulkImportResult {
  const registered = displayNames.has(coach.id);
  const current = displayNames.get(coach.id) ?? null;
  if (coach.displayName === null) {
    if (registered && current !== null) return { status: 'unchanged' };
    return {
      status: 'error',
      error: registered
        ? '表示名が空です。このコーチはまだ表示名を登録していないので、入れてください（表示名が無いと担当にできません）。'
        : '表示名が空です。新しく登録するコーチには表示名を入れてください。',
    };
  }
  if (!registered) return { status: 'new' };
  if (current === null) return { status: 'named' };
  return { status: current === coach.displayName ? 'unchanged' : 'renamed' };
}

/**
 * 確かめてから書くまでの間にそのコーチがログインしても食い違わないよう、1つの文で「無ければ作る・あれば表示名を変える」。
 * 最終利用（updated_at）は作るときだけ入れる（ログインしたコーチの最終利用を取り込みの日時で上書きしない）。
 */
function saveImportedCoach(env: Env, coach: { id: string; email: string; displayName: string }, now: string) {
  return dbFor(env)
    .insert(coaches)
    .values({ id: coach.id, email: coach.email, displayName: coach.displayName, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: coaches.id, set: { displayName: coach.displayName } })
    .run();
}

/** メールアドレス（小文字）ごとのコーチ。メールアドレスは一意（coaches_email_unique）なので、1つのメールアドレスに多くて1人。 */
async function coachesByEmails(env: Env, emails: string[]): Promise<Map<string, CoachRow>> {
  const db = dbFor(env);
  const rows = await Promise.all(chunksOf([...new Set(emails)]).map((chunk) =>
    db.select().from(coaches).where(inArray(sql`lower(${coaches.email})`, chunk)).all()));
  return new Map(rows.flat().map((row) => [row.email.toLowerCase(), row]));
}

async function adminActorOrThrow(env: Env, actorEmail: string): Promise<CoachRow> {
  const email = normalizeEmail(actorEmail);
  const actor = (await coachesByEmails(env, [email])).get(email);
  if (!actor || !isAdminCoach(env, actor)) {
    throw new BulkImportError(`取り込みを行う管理者（${email}）が見つかりません。ADMIN_USER_EMAILS か ADMIN_USER_IDS に入っていて、一度このツールにログインしたコーチのメールアドレスを指定してください。`);
  }
  return actor;
}

/** 同じお子さまかどうかは、会員番号とお名前で見る（兄弟で会員番号が同じことがあるため、番号だけでは決めない）。 */
function childKey(child: { memberNumber: string; name: string }): string {
  return `${child.memberNumber}\u0000${child.name}`;
}

interface ExistingChild {
  id: string;
  archived: boolean;
  links: { coachId: string; role: string }[];
}

async function existingChildrenOf(env: Env, entries: ChildBulkImportEntry[]): Promise<Map<string, ExistingChild[]>> {
  const keys = new Set(entries.map((entry) => childKey(entry.child)));
  const memberNumbers = [...new Set(entries.map((entry) => entry.child.memberNumber))];
  if (memberNumbers.length === 0) return new Map();
  const db = dbFor(env);
  // 仮の番号（CR00000）のお子さまは多くなりうるので、お名前は読んだあとで比べる。
  const rows = (await db
    .select({ id: children.id, memberNumber: children.memberNumber, name: children.name, archivedAt: children.archivedAt })
    .from(children)
    .where(inArray(children.memberNumber, memberNumbers))
    .all()).filter((row) => keys.has(childKey(row)));
  const links = (await Promise.all(chunksOf(rows.map((row) => row.id)).map((chunk) =>
    db.select({ childId: childCoaches.childId, coachId: childCoaches.coachId, role: childCoaches.role })
      .from(childCoaches)
      .where(inArray(childCoaches.childId, chunk))
      .all()))).flat();

  const byKey = new Map<string, ExistingChild[]>();
  for (const row of rows) {
    const child = { id: row.id, archived: row.archivedAt !== null, links: links.filter((link) => link.childId === row.id) };
    byKey.set(childKey(row), [...(byKey.get(childKey(row)) ?? []), child]);
  }
  return byKey;
}

/** 担当にできるのは表示名を登録したコーチだけ（管理画面の担当の追加と同じ。AGENTS.md §2.2）。 */
function assignableCoachesOf(coachMap: Map<string, CoachRow>, emails: string[], role: string) {
  const errors: string[] = [];
  const found: CoachRow[] = [];
  for (const email of emails) {
    const coach = coachMap.get(email);
    if (!coach) errors.push(`${role}のメールアドレス（${email}）のコーチがいません。先にコーチを取り込むか、メールアドレスを確かめてください。`);
    else if (!coach.displayName) errors.push(`${role}（${email}）の表示名が登録されていません。コーチの取り込みで表示名を入れてください。`);
    else found.push(coach);
  }
  return { coaches: found, errors };
}

/** 書き込まずに確かめるときだけ使う。書き込むときは createChildByAdmin・addMemberByAdmin が同じことを確かめる。 */
async function assertCanTakeAll(env: Env, coachesToLink: { coach: CoachRow; role: string }[]) {
  const errors: string[] = [];
  for (const { coach, role } of coachesToLink) {
    try {
      await assertCanTakeChild(env, coach.id);
    } catch (caught) {
      if (!(caught instanceof ChildLimitError)) throw caught;
      errors.push(`${role}（${coach.email}）はすでに${MAX_ACTIVE_CHILDREN_PER_COACH}名のお子さまを担当しています。`);
    }
  }
  if (errors.length > 0) throw new RowError(errors.join(' '));
}

/** 足せなかった担当があっても残りは足し、まとめて伝える。 */
async function addMembers(env: Env, actorCoachId: string, childId: string, members: CoachRow[], prefix: string) {
  const errors: string[] = [];
  let added = 0;
  for (const member of members) {
    try {
      await addMemberByAdmin(env, actorCoachId, childId, member.id);
      added += 1;
    } catch (caught) {
      if (!(caught instanceof AdminServiceError)) throw caught;
      errors.push(`ほかの担当（${member.email}）：${caught.message}`);
    }
  }
  if (errors.length > 0) {
    throw new RowError(`${prefix}足せなかった担当があります。${errors.join(' ')} 直してからもう一度流すと、足りない担当だけを足します。`, childId, added);
  }
  return added;
}

const DUPLICATE_CHILD_MESSAGE = '同じ会員番号・お名前の行が、この取り込みの中にほかにもあります。1行にまとめてください。';

async function importChild(
  env: Env,
  { actor, entry, coachMap, matches, dryRun }: {
    actor: CoachRow;
    entry: ChildBulkImportEntry;
    coachMap: Map<string, CoachRow>;
    matches: ExistingChild[];
    dryRun: boolean;
  },
): Promise<Omit<ChildBulkImportResult, 'memberNumber'>> {
  const owners = assignableCoachesOf(coachMap, [entry.ownerEmail], 'オーナー');
  const members = assignableCoachesOf(coachMap, entry.memberEmails, 'ほかの担当');
  const coachErrors = [...owners.errors, ...members.errors];
  const owner = owners.coaches[0];
  if (coachErrors.length > 0 || !owner) throw new RowError(coachErrors.join(' '));

  if (matches.length > 1) {
    throw new RowError('同じ会員番号・お名前のお子さまが、すでに2名以上登録されています。管理画面で確かめてください。');
  }
  const match = matches[0];
  if (match) {
    if (!match.links.some((link) => link.role === 'owner' && link.coachId === owner.id)) {
      throw new RowError('同じ会員番号・お名前のお子さまが、別のコーチをオーナーにして登録済みです。管理画面で確かめてください。', match.id);
    }
    const toAdd = members.coaches.filter((member) => !match.links.some((link) => link.coachId === member.id));
    if (dryRun) {
      // アーカイブ中のお子さまは担当の人数に数えないので、上限を確かめない（管理画面の担当の追加と同じ）。
      if (!match.archived) await assertCanTakeAll(env, toAdd.map((coach) => ({ coach, role: 'ほかの担当' })));
      return { status: 'existing', childId: match.id, addedMembers: toAdd.length };
    }
    const added = await addMembers(env, actor.id, match.id, toAdd, '');
    return { status: 'existing', childId: match.id, addedMembers: added };
  }

  if (dryRun) {
    await assertCanTakeAll(env, [
      { coach: owner, role: 'オーナー' },
      ...members.coaches.map((coach) => ({ coach, role: 'ほかの担当' })),
    ]);
    return { status: 'new', addedMembers: members.coaches.length };
  }
  let childId: string;
  try {
    childId = (await createChildByAdmin(env, actor.id, { ownerCoachId: owner.id, ...entry.child })).id;
  } catch (caught) {
    if (!(caught instanceof AdminServiceError)) throw caught;
    throw new RowError(`オーナー（${owner.email}）：${caught.message}`);
  }
  const added = await addMembers(env, actor.id, childId, members.coaches, 'お子さまは登録しましたが、');
  return { status: 'new', childId, addedMembers: added };
}

/**
 * お子さまを登録し、オーナーとほかの担当を付ける。Googleドライブのフォルダはここでは作らない
 * （数千人分を1回のリクエストで待てないため。取り込んだあとに保守用API の drive-folders でまとめて作る）。
 */
export async function importChildren(
  env: Env,
  actorEmail: string,
  rows: ChildBulkImportCells[],
  dryRun: boolean,
): Promise<ChildBulkImportResult[]> {
  const actor = await adminActorOrThrow(env, actorEmail);
  const parsed = rows.map(parseChildBulkImportCells);
  const entries = parsed.flatMap((result) => (result.ok ? [result.value] : []));
  const coachMap = await coachesByEmails(env, entries.flatMap((entry) => [entry.ownerEmail, ...entry.memberEmails]));
  const existing = await existingChildrenOf(env, entries);

  const seen = new Set<string>();
  const results: ChildBulkImportResult[] = [];
  for (const result of parsed) {
    if (!result.ok) {
      results.push({ status: 'error', addedMembers: 0, error: result.error });
      continue;
    }
    const entry = result.value;
    const memberNumber = entry.child.memberNumber;
    const key = childKey(entry.child);
    if (seen.has(key)) {
      results.push({ status: 'error', memberNumber, addedMembers: 0, error: DUPLICATE_CHILD_MESSAGE });
      continue;
    }
    seen.add(key);
    try {
      const imported = await importChild(env, { actor, entry, coachMap, matches: existing.get(key) ?? [], dryRun });
      results.push({ ...imported, memberNumber });
    } catch (caught) {
      if (!(caught instanceof RowError)) throw caught;
      results.push({
        status: 'error',
        ...(caught.childId ? { childId: caught.childId } : {}),
        memberNumber,
        addedMembers: caught.addedMembers,
        error: caught.message,
      });
    }
  }
  return results;
}
