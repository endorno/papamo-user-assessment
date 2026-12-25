import { z } from 'zod';

import { isValidMemberNumber, MEMBER_NUMBER_FORMAT_MESSAGE, normalizeMemberNumber } from '../domain/member-number';
import {
  currentObservationTexts,
  EXERCISES,
  EXT_EXERCISE_KEYS,
  MAX_EXERCISE_LEVEL,
  MIN_EXERCISE_LEVEL,
  type ExerciseKey,
} from '../master/exercises';
import { ENGAGEMENT_AXES, ENGAGEMENT_LEVEL_COUNT } from '../master/engagement';
import {
  COPM_MAX,
  COPM_RECORD_MAX,
  COPM_SCORE_DEFAULT,
  COPM_SCORE_MAX,
  COPM_SCORE_MIN,
  WANT_IDS,
  type WantId,
} from '../master/goals';
import { currentTroubleTexts, TROUBLE_ITEMS } from '../master/troubles';
import { isValidDateString, isValidMonthString } from '../domain/date';

export const exerciseKeySchema = z.enum(
  EXERCISES.map((exercise) => exercise.key) as [ExerciseKey, ...ExerciseKey[]],
);
export const honorificSchema = z.enum(['kun', 'chan', 'san']);
// 敬称とは連動させない（女の子でも「くん」で呼ぶなど、呼び方は家庭ごとに違うため）。
export const genderSchema = z.enum(['boy', 'girl', 'unspecified']);
export const gradeCodeSchema = z.enum([
  'k1',
  'k2',
  'k3',
  'e1',
  'e2',
  'e3',
  'e4',
  'e5',
  'e6',
  'j1',
  'j2',
  'j3',
  'h1',
  'h2',
  'h3',
]);
/** 登録・編集で選ぶ「いまの学年」。保存する学年に高校卒業以上を足したもの（保存のしかたは domain/grade.ts の storedGradeOf）。 */
export const gradeChoiceSchema = z.enum([...gradeCodeSchema.options, 'graduated']);

/**
 * 保存済みの到達値。0（Lv1 に取り組めなかった）〜 種目ごとの上限。
 * 種目が決まらない場面（一覧・レポートのレスポンス検証）はこちらで受ける。
 */
export const storedLevelSchema = z.number().int().min(MIN_EXERCISE_LEVEL).max(MAX_EXERCISE_LEVEL);

const dateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で入力してください。')
  .refine(isValidDateString, '存在する日付を入力してください。');
const monthSchema = z.string()
  .regex(/^\d{4}-\d{2}$/, '年月は YYYY-MM 形式で入力してください。')
  .refine(isValidMonthString, '存在する年月を入力してください。');
// Lv0〜 到達Lv。上限は種目ごとに持つ（あしあとものまね・信号ゲームは20、ほかは30）。
const levelSchemaFor = (maxLevel: number) => z.number().int().min(MIN_EXERCISE_LEVEL).max(maxLevel);
const lvFields = Object.fromEntries(EXERCISES.map((exercise) => [
  exercise.key,
  levelSchemaFor(exercise.maxLevel).optional(),
]));

/**
 * 自由記入欄の文字数上限。API の検証と入力欄の maxLength で同じ値を使う
 * （入力欄だけ上限なしにすると、超えた時点で自動保存が止まるため）。
 */
export const TEXT_LIMITS = {
  copmId: 100,
  copmText: 100,
  copmMemo: 300,
  observationNote: 500,
} as const;

/** 選択式の配列に同じ値が2つ以上入らないようにする。 */
const hasNoDuplicates = (items: readonly string[]) => new Set(items).size === items.length;
const DUPLICATE_MESSAGE = '同じ項目が重複しています。';

/**
 * 文言を保存値にしている選択（お困りごと・見えた動作）は、検証の前に過去の文言を今の文言へ置き換える。
 * マスタの文言を変えたあとも、保存済みの入力・端末に残った下書き・古い画面からの保存を止めないため
 * （master/former-texts.ts。AGENTS.md §6「選択肢の文言を変えるとき」）。
 */
function currentTextsBeforeCheck(toCurrent: (values: readonly unknown[]) => unknown[]) {
  return (value: unknown) => (Array.isArray(value) ? toCurrent(value) : value);
}

// 見えた動作（選択）。種目ごとに固定の選択肢から複数選ぶ。
const observationFields = Object.fromEntries(EXERCISES.map((exercise) => [
  exercise.key,
  z.preprocess(
    currentTextsBeforeCheck((values) => currentObservationTexts(exercise.key, values)),
    z.array(z.enum(exercise.observations.map((observation) => observation.text) as [string, ...string[]]))
      .max(exercise.observations.length)
      .refine(hasNoDuplicates, DUPLICATE_MESSAGE),
  ).optional(),
]));
const observationsSchema = z.object(observationFields).strict();
// 見えた動作（自由記入）。選択肢に当てはまらない動きだけを書く。
const observationNotesSchema = z.object(
  Object.fromEntries(EXERCISES.map((exercise) => [exercise.key, z.string().max(TEXT_LIMITS.observationNote).optional()])),
).strict();

const engagementSchema = z.object(
  Object.fromEntries(ENGAGEMENT_AXES.map(({ key }) => [
    key,
    z.number().int().min(0).max(ENGAGEMENT_LEVEL_COUNT - 1).optional(),
  ])),
).strict();

export const copmScoreSchema = z.number().int().min(COPM_SCORE_MIN).max(COPM_SCORE_MAX);
// ツール導入前（Excel）の前回の採点。前回の回が無い初回だけ持てる（既存会員の目標を前回と比べるため）。
// 下書きでは片方だけ選んだ状態も保存し、レポートを作るときに両方を求める。
const copmBaselineDraftSchema = z.object({
  performance: copmScoreSchema.optional(),
  satisfaction: copmScoreSchema.optional(),
}).strict();
const copmBaselineSchema = z.object({
  performance: copmScoreSchema,
  satisfaction: copmScoreSchema,
}).strict();
// 下書きでは文言が空の行も保存する（「目標を追加」した直後の行で自動保存を止めないため）。
// 空のまま残っている行は、レポートを作るときに止める。
const copmGoalSchema = z.object({
  id: z.string().min(1).max(TEXT_LIMITS.copmId).optional(),
  text: z.string().max(TEXT_LIMITS.copmText),
  memo: z.string().max(TEXT_LIMITS.copmMemo).default(''),
  performance: copmScoreSchema,
  satisfaction: copmScoreSchema,
  importance: copmScoreSchema,
  baseline: copmBaselineDraftSchema.optional(),
  // 追加前の目標はすべて継続していたため、未指定は継続として扱う。
  continueNext: z.boolean().optional(),
  // 「目標を追加」や事前アンケートで選んだ候補（できるようになりたいこと）。入力画面で目標の上に薄く出し、
  // 優先する領域を決めるときに候補の文も読む。自由に書いた行と、コーチが外した行は持たない（2026-11-10）。
  wantId: z.enum(WANT_IDS).optional(),
});
const copmSchema = z.array(copmGoalSchema).max(COPM_RECORD_MAX)
  .refine((goals) => goals.filter(isNextCopmGoal).length <= COPM_MAX, `次の3か月の目標は最大${COPM_MAX}つです。`)
  .refine((goals) => hasNoDuplicates(goals.flatMap((goal) => goal.id ? [goal.id] : [])), DUPLICATE_MESSAGE);
// レポートに載せる回は、文言の前後の空白を落として1文字以上を求める。
const completedCopmSchema = z.array(copmGoalSchema.extend({
  text: z.string().trim().min(1, '目標の文言を入力してください。').max(TEXT_LIMITS.copmText),
  baseline: copmBaselineSchema.optional(),
})).max(COPM_RECORD_MAX)
  .refine((goals) => goals.filter(isNextCopmGoal).length <= COPM_MAX, `次の3か月の目標は最大${COPM_MAX}つです。`)
  .refine((goals) => hasNoDuplicates(goals.flatMap((goal) => goal.id ? [goal.id] : [])), DUPLICATE_MESSAGE);

const troubleSchema = z.enum(TROUBLE_ITEMS as [string, ...string[]]);
const troublesSchema = z.preprocess(
  currentTextsBeforeCheck(currentTroubleTexts),
  z.array(troubleSchema).refine(hasNoDuplicates, DUPLICATE_MESSAGE),
);

export const assessmentDataDraftSchema = z.object({
  lv: z.object(lvFields).strict().default({}),
  observations: observationsSchema.default({}),
  observationNotes: observationNotesSchema.default({}),
  engagement: engagementSchema.default({}),
  troubles: troublesSchema.default([]),
  copm: copmSchema.default([]),
}).strict();

export const assessmentDataPatchSchema = z.object({
  lv: z.object(lvFields).strict().optional(),
  observations: observationsSchema.optional(),
  observationNotes: observationNotesSchema.optional(),
  engagement: engagementSchema.optional(),
  troubles: troublesSchema.optional(),
  copm: copmSchema.optional(),
}).strict();

export const assessmentDataCompletedSchema = z.object({
  lv: z.object(lvFields).strict(),
  observations: observationsSchema,
  observationNotes: observationNotesSchema,
  engagement: engagementSchema,
  troubles: troublesSchema,
  copm: completedCopmSchema,
}).strict();

/** 会員番号（接頭辞つき。AGENTS.md §2.2）。全角・小文字で届いても受け付けられるよう、そろえてから確かめる。 */
export const memberNumberSchema = z.string()
  .transform(normalizeMemberNumber)
  .refine(isValidMemberNumber, MEMBER_NUMBER_FORMAT_MESSAGE);

export const childCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(30),
  honorific: honorificSchema,
  gender: genderSchema.default('unspecified'),
  /** いまの学年（高校卒業以上を含む）。保存する学年と年度は API が storedGradeOf で決める。 */
  gradeCode: gradeChoiceSchema,
  joinedMonth: monthSchema,
  memberNumber: memberNumberSchema,
});

export const childPatchRequestSchema = z.object({
  name: z.string().trim().min(1).max(30).optional(),
  memberNumber: memberNumberSchema.optional(),
  honorific: honorificSchema.optional(),
  gender: genderSchema.optional(),
  gradeCode: gradeChoiceSchema.optional(),
  joinedMonth: monthSchema.optional(),
});

export const childImportRequestSchema = z.object({
  code: z.string().trim().regex(/^[A-HJ-NP-Z2-9]{4}-?[A-HJ-NP-Z2-9]{4}$/i),
});

export const assessmentCreateRequestSchema = z.object({
  unlockExt: z.boolean(),
});

export const assessmentPatchRequestSchema = z.object({
  assessedOn: dateSchema.optional(),
  unlockExt: z.boolean().optional(),
  data: assessmentDataPatchSchema,
  updatedAt: z.string().datetime(),
});

export const assessmentCompleteRequestSchema = z.object({
  updatedAt: z.string().datetime().optional(),
});

export const assessmentRevertRequestSchema = z.object({
  updatedAt: z.string().datetime(),
});

/** 1回分の入力（実施日・4・5種目目の開放・入力内容）。 */
export const assessmentInputSchema = z.object({
  assessedOn: dateSchema,
  unlockExt: z.boolean(),
  data: assessmentDataDraftSchema,
});

/**
 * レポートを作ったときの入力（reports.assessment_input）。
 * 完了後の編集はレポートを更新するまで反映しないため、前回との比較や子どもページの表示はこちらを正にする。
 */
export const reportedInputSchema = assessmentInputSchema.extend({
  data: assessmentDataCompletedSchema,
});

export const assessmentDetailSchema = z.object({
  id: z.string(),
  childId: z.string(),
  seqNo: z.number().int().positive(),
  status: z.enum(['draft', 'done']),
  assessedOn: dateSchema,
  coachId: z.string(),
  unlockExt: z.boolean(),
  prevAssessmentId: z.string().nullable(),
  masterVersion: z.string(),
  data: assessmentDataDraftSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  readOnly: z.boolean(),
  /** 完了済みの回だけ。レポートを作ったときの入力で、いまの入力との差分表示と「作成時に戻す」に使う。 */
  reported: assessmentInputSchema.nullable(),
  previous: z.object({
    id: z.string(),
    seqNo: z.number().int().positive(),
    assessedOn: dateSchema,
    status: z.literal('done'),
    lv: z.record(exerciseKeySchema, storedLevelSchema.optional()),
    troubles: z.array(z.string()),
    engagement: engagementSchema,
    copm: copmSchema,
  }).nullable(),
  child: z.object({
    id: z.string(),
    name: z.string(),
    honorific: honorificSchema,
    memberNumber: z.string(),
    archivedAt: z.string().datetime().nullable(),
    extUnlocked: z.boolean(),
  }),
});

export const assessmentResponseSchema = z.object({
  assessment: assessmentDetailSchema,
});

export const assessmentCreatedSchema = z.object({
  id: z.string(),
  childId: z.string(),
  seqNo: z.number().int().positive(),
  status: z.literal('draft'),
  assessedOn: dateSchema,
  unlockExt: z.boolean(),
  updatedAt: z.string().datetime(),
});

export const assessmentCreateResponseSchema = z.object({
  assessment: assessmentCreatedSchema,
});

/**
 * 4・5種目目の開放を取り消したときに残る入力を落とす。
 * 完了検証と食い違わないよう、API の保存時と Web の表示で同じ整理をする。
 */
export function withoutExtExerciseInput(data: AssessmentData, unlockExt: boolean): AssessmentData {
  if (unlockExt) return data;
  const lv = { ...data.lv };
  const observations = { ...data.observations };
  const observationNotes = { ...data.observationNotes };
  for (const key of EXT_EXERCISE_KEYS) {
    delete lv[key];
    delete observations[key];
    delete observationNotes[key];
  }
  return { ...data, lv, observations, observationNotes };
}

/** 目標（COPM）の新しい行。採点は中央の値から始める。候補から足した行は、その候補（wantId）を持つ。 */
export function emptyCopmGoal(text = '', wantId?: WantId): CopmGoal {
  return {
    text,
    memo: '',
    performance: COPM_SCORE_DEFAULT,
    satisfaction: COPM_SCORE_DEFAULT,
    importance: COPM_SCORE_DEFAULT,
    ...(wantId ? { wantId } : {}),
  };
}

/** 次の3か月に取り組み、次回に引き継ぐ目標。旧データは全件を対象にする。 */
export function isNextCopmGoal(goal: { continueNext?: boolean }): boolean {
  return goal.continueNext !== false;
}

/** 新しい目標を同じ文言で追加しても、別の目標として比較する。ID追加前の記録だけ文言で照合する。 */
export function previousCopmGoal(goal: CopmGoal, previous: readonly CopmGoal[]): CopmGoal | undefined {
  return previous.find((candidate) => isNextCopmGoal(candidate) && (
    goal.id ? candidate.id === goal.id : !candidate.id && candidate.text === goal.text
  ));
}

/**
 * 目標の前回の採点。前回の回から引き継いだ目標はその採点、無ければツール導入前（Excel）の採点（baseline）。
 * 新しく立てた目標は undefined。レポートと集計用シートで同じ値になるよう、ここだけで決める。
 */
export function previousCopmScoresOf(goal: CompletedCopmGoal, previousGoals: readonly CopmGoal[]) {
  const previous = previousCopmGoal(goal, previousGoals);
  return previous
    ? { performance: previous.performance, satisfaction: previous.satisfaction, importance: previous.importance }
    : goal.baseline && { ...goal.baseline };
}

export type CopmBaselineKey = keyof NonNullable<CopmGoal['baseline']>;

/** 前回の点数（ツール導入前）の片方を選び直す。両方とも空になったら前回の点数ごと外す（新しく立てた目標と同じ扱いにするため）。 */
export function withCopmBaseline(goal: CopmGoal, key: CopmBaselineKey, value: number | undefined): CopmGoal {
  const { baseline, ...rest } = goal;
  const next = { ...baseline };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next.performance === undefined && next.satisfaction === undefined ? rest : { ...rest, baseline: next };
}

/** 前回の点数が片方だけの目標。前回と比べられないため、レポートを作る前に両方を求める。 */
export function hasPartialCopmBaseline(goal: CopmGoal): boolean {
  return goal.baseline !== undefined
    && (goal.baseline.performance === undefined || goal.baseline.satisfaction === undefined);
}

export function parseStoredAssessmentData(value: unknown): AssessmentData {
  return assessmentDataDraftSchema.parse(value);
}

export function parseStoredCompletedData(value: unknown): CompletedAssessmentData {
  return assessmentDataCompletedSchema.parse(value);
}

export type AssessmentData = z.infer<typeof assessmentDataDraftSchema>;
export type CompletedAssessmentData = z.infer<typeof assessmentDataCompletedSchema>;
export type CopmGoal = z.infer<typeof copmGoalSchema>;
/** 完了した回の目標（文言が空でなく、前回の採点は遂行度・満足度の両方がそろっている）。 */
export type CompletedCopmGoal = CompletedAssessmentData['copm'][number];
export type Honorific = z.infer<typeof honorificSchema>;
export type Gender = z.infer<typeof genderSchema>;
export type ChildCreateRequest = z.infer<typeof childCreateRequestSchema>;
export type ChildPatchRequest = z.infer<typeof childPatchRequestSchema>;
export type AssessmentPatchRequest = z.infer<typeof assessmentPatchRequestSchema>;
export type AssessmentDetail = z.infer<typeof assessmentDetailSchema>;
export type AssessmentInput = z.infer<typeof assessmentInputSchema>;
export type ReportedInput = z.infer<typeof reportedInputSchema>;
