import { z } from 'zod';

// 表示名のスキーマは、一括登録（domain/bulk-import.ts）からも循環せずに読めるよう schema/coach.ts に置く（下の export * で公開する）。
import { displayNameSchema } from './schema/coach';

export const apiHealthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('api'),
});

export const updateMeRequestSchema = z.object({
  displayName: displayNameSchema,
});

export const meResponseSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  displayName: displayNameSchema.nullable(),
  /** Googleドライブの自分のフォルダ。まだ作っていなければ null（お子さまを登録したとき・フォルダを開いたときに作る）。 */
  driveFolderUrl: z.string().url().nullable(),
  /** Googleドライブへの保存が設定されているか。フォルダを開くリンクを出すかどうかに使う（まだフォルダが無くても出す）。 */
  driveEnabled: z.boolean(),
  /** 管理者（/admin で全お子さまを見られる）か。メニュー構築サイトの管理者と同じ人（AGENTS.md §2.1）。 */
  isAdmin: z.boolean(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

export * from './domain';
export * from './master';
export * from './report';
export * from './schema';
