import { activeExerciseKeys, type ExerciseKey } from '../master/exercises';
import { addDays, addMonthsClamped, daysBetween, nextDueDate, todayInJst } from './date';

/** 次回予定日のこの日数前から「次回が近い」（due）にする（AGENTS.md §2.3）。 */
export const DUE_SOON_DAYS = 14;

export interface AssessmentProgress {
  status: 'draft' | 'done';
  assessedOn: string;
  unlockExt: boolean;
  lv: Partial<Record<ExerciseKey, number>>;
  troubles: string[];
}

export interface ChildStatusInput {
  archivedAt: string | null;
  assessments: AssessmentProgress[];
}

/** 予定に対する状態は完了回の実施日だけで決まるので、入力の中身は要らない。 */
export interface ChildScheduleInput {
  archivedAt: string | null;
  assessments: Pick<AssessmentProgress, 'status' | 'assessedOn'>[];
}

export type ChildListState =
  | { key: 'draft'; label: string; filled: number; total: number; order: 0 }
  | { key: 'first'; label: string; order: 1 }
  | { key: 'due'; label: string; daysLeft: number; order: 0.5 }
  | { key: 'ok'; label: string; dueDate: string; order: 2 };

/** 入力中かどうかを問わない、予定に対する状態。 */
export type ChildScheduleState = Exclude<ChildListState, { key: 'draft' }>;

export function assessmentProgress(input: AssessmentProgress): { filled: number; total: number } {
  const keys = activeExerciseKeys(input.unlockExt);
  const levels = keys.filter((key) => input.lv[key] !== undefined).length;
  const trouble = input.troubles.length > 0 ? 1 : 0;
  return { filled: levels + trouble, total: keys.length + 1 };
}

/** 担当一覧の状態。入力中の回があれば、予定に対する状態より先に「入力中」を出す（そのコーチが続きを入れるため）。 */
export function stateOf(
  child: ChildStatusInput,
  today = todayInJst(),
): ChildListState | null {
  if (child.archivedAt) {
    return null;
  }

  const draft = child.assessments.find((assessment) => assessment.status === 'draft');
  if (draft) {
    const progress = assessmentProgress(draft);
    return {
      key: 'draft',
      label: `アセスメント入力中（${progress.filled}/${progress.total}）`,
      ...progress,
      order: 0,
    };
  }

  return scheduleStateOf(child, today);
}

/**
 * 完了した回だけで決まる、予定に対する状態（初回未実施／次回が近い・過ぎている／予定どおり）。
 * 管理画面の一覧はこちらを使う。入力中の回は完了するまで数えないので、未完了の子どもを状態ごとにまとめて見られる。
 */
export function scheduleStateOf(
  child: ChildScheduleInput,
  today = todayInJst(),
): ChildScheduleState | null {
  if (child.archivedAt) {
    return null;
  }

  const completed = child.assessments
    .filter((assessment) => assessment.status === 'done')
    .sort((a, b) => a.assessedOn.localeCompare(b.assessedOn))
    .at(-1);
  if (!completed) {
    return { key: 'first', label: '初回アセスメント未実施', order: 1 };
  }

  const dueDate = nextDueDate(completed.assessedOn);
  const daysLeft = daysBetween(today, dueDate);
  if (daysLeft <= DUE_SOON_DAYS) {
    return {
      key: 'due',
      label: daysLeft < 0 ? `予定日を${-daysLeft}日過ぎています` : `次回まであと${daysLeft}日`,
      daysLeft,
      order: 0.5,
    };
  }

  return { key: 'ok', label: `次回 ${dueDate} 予定`, dueDate, order: 2 };
}

/**
 * 今日の時点で「次回が近い・過ぎている」（due）になる、直近の完了回の実施日の上限。
 * 管理画面の一覧を DB で絞り込むとき、月末の切り詰めを SQL で再現せずに実施日の比較だけで済ませるために使う。
 * 次回予定日（実施日の3か月後）は実施日が後ろほど遅い（同じこともある）ので、境目の実施日は1つに決まる。
 */
export function lastDueAssessedOn(today = todayInJst()): string {
  const limit = addDays(today, DUE_SOON_DAYS);
  let candidate = addMonthsClamped(limit, -3);
  while (nextDueDate(addDays(candidate, 1)) <= limit) {
    candidate = addDays(candidate, 1);
  }
  return candidate;
}
