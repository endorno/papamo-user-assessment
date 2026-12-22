import { normalizeEmail } from '@papamo/shared';
import { and, eq, ne, sql } from 'drizzle-orm';

import { dbFor } from '../db/client';
import { coaches } from '../db/schema';
import type { CoachRecord, Env } from '../env';

const COACH_EMAIL_INDEX = 'coaches_email_unique';

/**
 * 同じメールアドレスのコーチが、別の ID ですでにいる（メニュー構築サイトでアカウントを作り直したときなど）。
 * 黙って2つ目の行を作ると担当が古い行に残るので、作らずに止め、開発者が古い行を新しい ID へ移す
 * （AGENTS.md §2.1・docs/coach-offboarding.md「アカウントを作り直したとき」）。
 */
export class CoachEmailConflictError extends Error {
  constructor(readonly existingCoachId: string | null) {
    super('同じメールアドレスのコーチが、別の ID ですでにいます。');
    this.name = 'CoachEmailConflictError';
  }
}

/** メールアドレスの一意の制約（coaches_email_unique）に当たった失敗か。Drizzle は D1 の失敗を cause に包むので、たどって見る。 */
export function isCoachEmailConflict(caught: unknown): boolean {
  for (let current: unknown = caught; current instanceof Error; current = current.cause) {
    if (current.message.includes(COACH_EMAIL_INDEX)) return true;
  }
  return false;
}

/** そのメールアドレス（大文字・小文字を問わない）を持つ、指定した ID 以外のコーチ。メールアドレスは一意なので多くて1人。 */
export async function otherCoachWithEmail(env: Env, email: string, exceptCoachId: string): Promise<string | null> {
  const row = await dbFor(env)
    .select({ id: coaches.id })
    .from(coaches)
    .where(and(sql`lower(${coaches.email}) = ${normalizeEmail(email)}`, ne(coaches.id, exceptCoachId)))
    .get();
  return row?.id ?? null;
}

/** 保存後のコーチ情報を読み直して返す。行が消えているのは想定外なので例外にする。 */
async function coachRecord(env: Env, coachId: string): Promise<CoachRecord> {
  const row = await dbFor(env).select().from(coaches).where(eq(coaches.id, coachId)).get();
  if (!row) {
    throw new Error('コーチ情報の取得に失敗しました。');
  }
  return { id: row.id, email: row.email, displayName: row.displayName };
}

/**
 * ログインのたびに、ID（Supabase の user id）で行を作るか、メールアドレスと最終利用を更新する。
 * 同じメールアドレスの別の ID の行があれば一意の制約で止まるので、CoachEmailConflictError にする。
 * 先に確かめずに書いて失敗を拾うのは、毎回のリクエストで問い合わせを増やさないため。
 */
export async function upsertCoach(
  env: Env,
  input: { id: string; email: string },
): Promise<CoachRecord> {
  const now = new Date().toISOString();
  const email = normalizeEmail(input.email);

  try {
    await dbFor(env)
      .insert(coaches)
      .values({
        id: input.id,
        email,
        displayName: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: coaches.id,
        set: {
          email,
          updatedAt: now,
        },
      })
      .run();
  } catch (caught) {
    if (!isCoachEmailConflict(caught)) throw caught;
    throw new CoachEmailConflictError(await otherCoachWithEmail(env, email, input.id));
  }

  return coachRecord(env, input.id);
}

export async function updateCoachDisplayName(
  env: Env,
  coachId: string,
  displayName: string,
): Promise<CoachRecord> {
  await dbFor(env)
    .update(coaches)
    .set({ displayName, updatedAt: new Date().toISOString() })
    .where(eq(coaches.id, coachId))
    .run();

  return coachRecord(env, coachId);
}

/** Googleドライブの自分のフォルダ。オーナーのお子さまのレポートを初めて保存したときに作る。 */
export async function coachDriveFolderId(env: Env, coachId: string): Promise<string | null> {
  const row = await dbFor(env).select({ driveFolderId: coaches.driveFolderId }).from(coaches).where(eq(coaches.id, coachId)).get();
  return row?.driveFolderId ?? null;
}
