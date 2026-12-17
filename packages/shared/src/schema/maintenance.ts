import { z } from 'zod';

/**
 * 保守用API（`/api/maintenance/*`）。コーチの画面からは使わず、開発者が手元のスクリプトから保守用のトークンで呼ぶ
 * （apps/api/scripts/ の backfill-drive-folders.mjs・bulk-import.mjs。docs/google-drive.md・docs/bulk-import.md）。
 */

/**
 * フォルダをまとめて作るとき、1回のリクエストで扱うお子さまの人数。1人あたり D1 を10回ほど・Drive を2〜3回呼ぶので、
 * 1回の呼び出しで送れるクエリ数の上限に十分な余裕を残す。
 */
export const DRIVE_FOLDER_BACKFILL_DEFAULT_LIMIT = 10;
export const DRIVE_FOLDER_BACKFILL_MAX_LIMIT = 25;

export const driveFolderBackfillStatusResponseSchema = z.object({
  /** お子さまのフォルダの記録が無いお子さま（アーカイブ中を除く）の人数。 */
  missing: z.number().int().nonnegative(),
});

export const driveFolderBackfillRequestSchema = z.object({
  /** 前の応答の `next`。ID の順に、これより後のお子さまを扱う。省略・null なら最初から。 */
  after: z.string().min(1).max(64).nullable().optional(),
  limit: z.number().int().min(1).max(DRIVE_FOLDER_BACKFILL_MAX_LIMIT).optional(),
});

/** 失敗の分け方は services/google-drive.ts の driveFailureKind と同じ。 */
export const driveFolderBackfillFailureSchema = z.enum(['setup', 'busy', 'unknown']);

export const driveFolderBackfillResponseSchema = z.object({
  /** 今回扱ったお子さま（ID だけ。名前は返さない）。途中で削除されたお子さまは含めない。 */
  results: z.array(z.object({
    childId: z.string(),
    ok: z.boolean(),
    reason: driveFolderBackfillFailureSchema.optional(),
  })),
  /** 次のリクエストの `after`。止まったお子さまは含まないので、同じ値で送り直せばそのお子さまからやり直す。 */
  next: z.string().nullable(),
  /** `next` より後で、まだフォルダの無いお子さまの人数。0 なら一巡した。 */
  remaining: z.number().int().nonnegative(),
  /**
   * 途中で止めた理由。setup（鍵・共有ドライブの権限など、続けても全員失敗する）は直してからやり直す。
   * busy（Drive の混雑。送り直しても通らなかった）は少し待ってから同じ `next` で続ける。
   */
  stopped: z.enum(['setup', 'busy']).nullable(),
});

export type DriveFolderBackfillStatusResponse = z.infer<typeof driveFolderBackfillStatusResponseSchema>;
export type DriveFolderBackfillRequest = z.infer<typeof driveFolderBackfillRequestSchema>;
export type DriveFolderBackfillResponse = z.infer<typeof driveFolderBackfillResponseSchema>;

/*
 * サービス開始時の一括登録（docs/bulk-import.md）。CSV のセルの値をそのまま送り、表記のゆれはサーバーでそろえる
 * （domain/bulk-import.ts）。1行ずつ結果を返し、直す必要のある行があってもほかの行は扱う。
 * `dryRun` が true なら書き込まずに、書き込んだらどうなるかだけを返す（取り込む前に確かめるため）。
 */

/** 1行の値の長さの上限（取り違えて大きな値を送ったときに止める）。 */
const BULK_IMPORT_CELL_MAX_LENGTH = 500;
const bulkImportCellSchema = z.string().max(BULK_IMPORT_CELL_MAX_LENGTH);

/** コーチは1人あたり D1 を1〜2回呼ぶだけなので多めに送れる。 */
export const COACH_BULK_IMPORT_MAX_ROWS = 50;

/**
 * お子さまは1人あたり D1 を数回（ほかの担当1名ごとに5回ほど）呼ぶ。1回の呼び出しで送れるクエリ数の上限
 * （Workers Paid で1000）に余裕を残す。
 */
export const CHILD_BULK_IMPORT_MAX_ROWS = 20;

export const coachBulkImportRequestSchema = z.object({
  dryRun: z.boolean(),
  /**
   * id はメニュー構築サイト（Supabase）のユーザーID。スクリプトがメールアドレスから引いて入れる。
   * displayName は空欄なら指定なし（登録済みのコーチの表示名を変えない。新しく登録するコーチには要る）。
   */
  coaches: z.array(z.object({
    id: bulkImportCellSchema,
    email: bulkImportCellSchema,
    displayName: bulkImportCellSchema,
  }).strict()).min(1).max(COACH_BULK_IMPORT_MAX_ROWS),
});

/**
 * new＝コーチを登録する、named＝このツールに一度ログインしたが表示名が無いので入れる、
 * renamed＝登録済みの表示名を指定の表示名に変える（本人が入れた表示名も上書きする。2026-12-17）、
 * unchanged＝表示名が指定と同じか、指定が無い、error＝直す必要がある。
 */
export const coachBulkImportStatusSchema = z.enum(['new', 'named', 'renamed', 'unchanged', 'error']);

export const coachBulkImportResponseSchema = z.object({
  /** 送った行と同じ順。 */
  results: z.array(z.object({
    status: coachBulkImportStatusSchema,
    error: z.string().optional(),
  })),
});

export const childBulkImportRequestSchema = z.object({
  dryRun: z.boolean(),
  /** 取り込みを行う管理者のメールアドレス（ADMIN_USER_EMAILS か ADMIN_USER_IDS に入っていて、一度ログインしたコーチ）。操作の記録に残す。 */
  actorEmail: bulkImportCellSchema,
  children: z.array(z.object({
    memberNumber: bulkImportCellSchema,
    name: bulkImportCellSchema,
    honorific: bulkImportCellSchema,
    /** 空欄は「選ばない」。 */
    gender: bulkImportCellSchema,
    grade: bulkImportCellSchema,
    joinedMonth: bulkImportCellSchema,
    ownerEmail: bulkImportCellSchema,
    /** オーナーのほかに担当するコーチ（1つのセルに区切って並べる）。空欄なら担当はオーナーだけ。 */
    memberEmails: bulkImportCellSchema,
  }).strict()).min(1).max(CHILD_BULK_IMPORT_MAX_ROWS),
});

/**
 * new＝新しく登録する、existing＝同じ会員番号・お名前のお子さまが登録済み（オーナーが同じなら、足りない担当だけを足す）、
 * error＝直す必要がある（登録したあとに担当を足せなかったときは childId も返す）。
 */
export const childBulkImportStatusSchema = z.enum(['new', 'existing', 'error']);

export const childBulkImportResponseSchema = z.object({
  /** 送った行と同じ順。 */
  results: z.array(z.object({
    status: childBulkImportStatusSchema,
    childId: z.string().optional(),
    /** そろえた会員番号。スクリプトが CSV 全体で同じお子さまの行が重なっていないかを確かめるのに使う。 */
    memberNumber: z.string().optional(),
    /** 足した（dryRun なら足す）ほかの担当の人数。 */
    addedMembers: z.number().int().nonnegative(),
    error: z.string().optional(),
  })),
});

export type CoachBulkImportRequest = z.infer<typeof coachBulkImportRequestSchema>;
export type CoachBulkImportResponse = z.infer<typeof coachBulkImportResponseSchema>;
export type CoachBulkImportResult = CoachBulkImportResponse['results'][number];
export type ChildBulkImportRequest = z.infer<typeof childBulkImportRequestSchema>;
export type ChildBulkImportResponse = z.infer<typeof childBulkImportResponseSchema>;
export type ChildBulkImportResult = ChildBulkImportResponse['results'][number];
