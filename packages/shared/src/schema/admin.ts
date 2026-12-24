import { z } from 'zod';

import { childCreateRequestSchema, genderSchema, gradeCodeSchema, honorificSchema } from './assessment';
import { childScheduleStateSchema, childViewSchema } from './child';

/**
 * 管理画面（/admin）の API。管理者だけが使え、すべてのお子さまを見られる（AGENTS.md §2.2）。
 * 管理者がアプリで行う書き込みは担当の付け外しだけで、操作は admin_audit_logs に残す。
 */

export const adminCoachSchema = z.object({
  id: z.string(),
  /** 表示名を登録していないコーチは null（担当には選べない）。 */
  displayName: z.string().nullable(),
  email: z.string(),
  /** 最後にこのツールを使った日時（認証のたびに更新される coaches.updated_at）。 */
  lastSeenAt: z.string(),
  createdAt: z.string(),
});

export const childCoachRoleSchema = z.enum(['owner', 'member']);

export const adminChildLinkSchema = z.object({
  coachId: z.string(),
  role: childCoachRoleSchema,
  /** 担当になった日時（オーナーへ上がった日ではなく、最初に紐づいた日）。 */
  linkedAt: z.string(),
});

export const adminChildSchema = z.object({
  id: z.string(),
  name: z.string(),
  honorific: honorificSchema,
  memberNumber: z.string(),
  gradeCode: gradeCodeSchema,
  grade: childViewSchema.shape.grade,
  joinedMonth: z.string(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  /** 共有コード（XXXX-XXXX）。コーチから聞いたコードでも探せるよう一覧にも載せる。 */
  shareCode: z.string(),
  ownerShareCode: z.string(),
  /** オーナーが先頭。 */
  coaches: z.array(adminChildLinkSchema),
  /**
   * 完了した回で決まる状態（scheduleStateOf）。担当一覧と違い「入力中」は状態にせず、
   * 未完了の子どもを初回未実施・次回が近い・予定どおりにまとめて見られるようにする。入力中の回は draft で示す。
   */
  state: childScheduleStateSchema.nullable(),
  /** 直近の完了回（レポートに反映した実施日）。 */
  latestCompleted: z.object({
    id: z.string(),
    seqNo: z.number().int().positive(),
    assessedOn: z.string(),
    /** その回のレポートを最後に作ったコーチ。 */
    coachId: z.string(),
  }).nullable(),
  draft: z.object({ id: z.string(), seqNo: z.number().int().positive() }).nullable(),
});

/**
 * 一覧の1ページの人数。D1 のバインド変数の上限（100）があるため、ページのお子さまの ID を
 * `IN (...)` に並べる問い合わせが収まるよう、この数を大きくしすぎない。
 */
export const ADMIN_CHILDREN_PAGE_SIZE = 50;

/** 検索語の長さの上限。これより長い分は落とす。 */
export const ADMIN_SEARCH_MAX_LENGTH = 100;

/** 共有コードは英数字なので、名前の一部を打っている途中で当たらないよう、この文字数から探す。 */
export const ADMIN_SHARE_CODE_SEARCH_MIN_LENGTH = 4;

export const ADMIN_CHILD_SCOPES = ['active', 'archived', 'all'] as const;
export const ADMIN_CHILD_STATE_FILTERS = ['all', 'first', 'due', 'ok'] as const;
export const ADMIN_CHILD_SORTS = ['state', 'name', 'created'] as const;
export const ADMIN_CHILD_ROLE_FILTERS = ['any', 'owner'] as const;

export type AdminChildScope = (typeof ADMIN_CHILD_SCOPES)[number];
export type AdminChildStateFilter = (typeof ADMIN_CHILD_STATE_FILTERS)[number];
export type AdminChildSort = (typeof ADMIN_CHILD_SORTS)[number];
export type AdminChildRoleFilter = (typeof ADMIN_CHILD_ROLE_FILTERS)[number];

/**
 * 一覧の条件（GET /admin/children の検索パラメータ。Web は URL にも同じ名前で残す）。
 * 手で書き換えた URL でも一覧が出るよう、不正な値は既定に戻す。
 */
export const adminChildrenQuerySchema = z.object({
  /** お名前・会員番号（一部一致）・共有コード（4文字から）・担当コーチの名前とメール。 */
  q: z.string().catch('').transform((value) => value.trim().slice(0, ADMIN_SEARCH_MAX_LENGTH)),
  /** このコーチが担当しているお子さまだけ。 */
  coach: z.string().min(1).optional().catch(undefined),
  /** coach と一緒に使う。owner ならそのコーチがオーナーのお子さまだけ。 */
  role: z.enum(ADMIN_CHILD_ROLE_FILTERS).catch('any'),
  scope: z.enum(ADMIN_CHILD_SCOPES).catch('active'),
  state: z.enum(ADMIN_CHILD_STATE_FILTERS).catch('all'),
  sort: z.enum(ADMIN_CHILD_SORTS).catch('state'),
  page: z.coerce.number().int().min(1).catch(1),
});

const countSchema = z.number().int().nonnegative();

export const adminChildrenResponseSchema = z.object({
  children: z.array(adminChildSchema),
  /** このページのお子さまの担当と、最後の回のレポートを作ったコーチ。 */
  coaches: z.array(adminCoachSchema),
  /** 返したページ。条件を変えてページが減ったときは最後のページに寄せる。 */
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  /** 条件に合うお子さまの人数（ページに分ける前）。 */
  total: countSchema,
  /**
   * 検索・コーチの条件に合うお子さまの、在籍ごとと状態ごとの人数。在籍・状態の絞り込みの前の数で、切り替えの目安に出す。
   * 状態はアーカイブ中のお子さまに無いので、states は在籍中のお子さまだけを数える。
   */
  counts: z.object({
    active: countSchema,
    archived: countSchema,
    states: z.object({ first: countSchema, due: countSchema, ok: countSchema }),
  }),
});

/** コーチの一覧（管理画面の「コーチ」タブと、担当にするコーチを選ぶ欄）。 */
export const adminCoachSummarySchema = adminCoachSchema.extend({
  /** 担当しているお子さまの人数（アーカイブ中を除く）。 */
  activeChildren: countSchema,
  /** そのうちオーナーのお子さま。 */
  ownedChildren: countSchema,
});

export const adminCoachesResponseSchema = z.object({
  coaches: z.array(adminCoachSummarySchema),
});

/** 管理者が、ほかのコーチをオーナーにしてお子さまを登録する（AGENTS.md §2.2）。オーナーは必須。 */
export const adminChildCreateRequestSchema = childCreateRequestSchema.extend({
  ownerCoachId: z.string().min(1),
});

export const adminAuditActionSchema = z.enum(['add_member', 'transfer_owner', 'remove_member', 'create_child', 'archive_child', 'unarchive_child', 'update_child']);

export const adminAuditLogSchema = z.object({
  id: z.string(),
  action: adminAuditActionSchema,
  actorCoachId: z.string(),
  targetCoachId: z.string(),
  /** オーナーを移したときの元のオーナー。 */
  previousOwnerId: z.string().nullable(),
  createdAt: z.string(),
});

export const adminChildAssessmentSchema = z.object({
  id: z.string(),
  seqNo: z.number().int().positive(),
  status: z.enum(['draft', 'done']),
  assessedOn: z.string(),
  /** 完了回はレポートを最後に作ったコーチ、下書きは始めたコーチ。 */
  coachId: z.string(),
  completedAt: z.string().nullable(),
  reportAvailable: z.boolean(),
  hasUnreportedChanges: z.boolean(),
});

export const adminChildDetailSchema = adminChildSchema.extend({
  gender: genderSchema,
  extUnlocked: z.boolean(),
  createdBy: z.string(),
  driveFolderUrl: z.string().url().nullable(),
  /** 新しい回が先頭。 */
  assessments: z.array(adminChildAssessmentSchema),
  /** 新しい操作が先頭。 */
  auditLogs: z.array(adminAuditLogSchema),
});

export const adminChildDetailResponseSchema = z.object({
  child: adminChildDetailSchema,
  /** このお子さまに関わったコーチ（担当・各回・登録・操作の記録）。担当にする候補は GET /admin/coaches から選ぶ。 */
  coaches: z.array(adminCoachSchema),
});

export const adminChildCoachRequestSchema = z.object({
  coachId: z.string().min(1),
});

export type AdminCoach = z.infer<typeof adminCoachSchema>;
export type AdminCoachSummary = z.infer<typeof adminCoachSummarySchema>;
export type AdminChild = z.infer<typeof adminChildSchema>;
export type AdminChildrenQuery = z.infer<typeof adminChildrenQuerySchema>;
export type AdminChildrenResponse = z.infer<typeof adminChildrenResponseSchema>;
export type AdminChildDetail = z.infer<typeof adminChildDetailSchema>;
export type AdminAuditAction = z.infer<typeof adminAuditActionSchema>;
export type AdminAuditLog = z.infer<typeof adminAuditLogSchema>;
export type AdminChildCreateRequest = z.infer<typeof adminChildCreateRequestSchema>;
