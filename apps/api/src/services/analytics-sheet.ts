import {
  ENGAGEMENT_AXES,
  EXERCISES,
  formatCoachName,
  isNextCopmGoal,
  previousCopmScoresOf,
  TROUBLE_CATEGORIES,
  type CompletedCopmGoal,
  type ReportedInput,
} from '@papamo/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import { dbFor } from '../db/client';
import { assessments, children, coaches, reports } from '../db/schema';
import type { Env } from '../env';
import { describeError } from '../http/errors';
import { confirmedInputOf } from './assessments';
import { createGoogleSender, serviceAccountOf } from './google-drive';
import { createSpreadsheetClient, sheetDate, type Cell, type SpreadsheetClient } from './google-sheets';

/*
 * 完了したアセスメントと目標（COPM）を、SV が集計に使うスプレッドシートへ書き出す（docs/analytics-sheet.md）。
 * 絞り込みや集計の条件は変わりやすいので持たず、素の一覧だけを渡す。集計はシートの別のタブで行ってもらう。
 */

export const ASSESSMENT_TAB = 'アセスメント';
export const GOAL_TAB = '目標（COPM）';
export const INFO_TAB = 'このシートについて';

// 全件を一度に読むと Worker のメモリ（128MB）に収まらなくなるため、少しずつ読んで書く。
const ASSESSMENTS_PER_READ = 200;
const LIST_SEPARATOR = '\n';

interface ExportedAssessment {
  id: string;
  childId: string;
  seqNo: number;
  isLatest: boolean;
  memberNumber: string;
  archived: boolean;
  coachName: string;
  coachEmail: string;
  input: ReportedInput;
  previousGoals: CompletedCopmGoal[];
}

interface Column<T> {
  title: string;
  value: (row: T) => Cell;
  date?: boolean;
}

/** 両方のタブの先頭に置く、どの回かを表す列。2つのタブはアセスメントIDでつながる。 */
const COMMON_COLUMNS: Column<ExportedAssessment>[] = [
  { title: 'アセスメントID', value: (row) => row.id },
  { title: 'お子さまID', value: (row) => row.childId },
  { title: '会員番号', value: (row) => row.memberNumber },
  { title: '実施日', value: (row) => sheetDate(row.input.assessedOn), date: true },
  { title: '何回目', value: (row) => row.seqNo },
  { title: '最新の回', value: (row) => (row.isLatest ? 'はい' : 'いいえ') },
  { title: '実施コーチ名', value: (row) => row.coachName },
  { title: '実施コーチアドレス', value: (row) => row.coachEmail },
  { title: '在籍', value: (row) => (row.archived ? 'アーカイブ中' : '在籍中') },
];

function linkColumns(origin: string): Column<ExportedAssessment>[] {
  return [
    { title: 'お子さまの詳細ページ', value: (row) => `${origin}/children/${row.childId}` },
    { title: 'レポート', value: (row) => `${origin}/reports/${row.id}` },
  ];
}

const RESULT_COLUMNS: Column<ExportedAssessment>[] = [
  ...EXERCISES.map(({ key, name }): Column<ExportedAssessment> => (
    { title: `${name} Lv`, value: (row) => row.input.data.lv[key] ?? null }
  )),
  // 平均を出せるよう数字で入れる（1〜5。意味は INFO_TAB に載せる）。
  ...ENGAGEMENT_AXES.map(({ key, title }): Column<ExportedAssessment> => ({
    title: `${title}（1〜5）`,
    value: ({ input }) => {
      const level = input.data.engagement[key];
      return level === undefined ? null : level + 1;
    },
  })),
  { title: 'お困りごとの数', value: (row) => row.input.data.troubles.length },
  ...TROUBLE_CATEGORIES.map(({ title, items }): Column<ExportedAssessment> => ({
    title: `お困りごと：${title}`,
    value: ({ input }) => items.map((item) => item.text)
      .filter((text) => input.data.troubles.includes(text))
      .join(LIST_SEPARATOR),
  })),
];

interface ExportedGoal {
  assessment: ExportedAssessment;
  goal: CompletedCopmGoal;
  position: number;
  previous: ReturnType<typeof previousCopmScoresOf>;
}

function scoreColumns(label: string, key: 'performance' | 'satisfaction'): Column<ExportedGoal>[] {
  return [
    { title: `${label}（前回）`, value: ({ previous }) => previous?.[key] ?? null },
    { title: `${label}（今回）`, value: ({ goal }) => goal[key] },
    {
      title: `${label}（差）`,
      value: ({ goal, previous }) => (previous ? goal[key] - previous[key] : null),
    },
  ];
}

const GOAL_COLUMNS: Column<ExportedGoal>[] = [
  { title: '目標の番号', value: ({ position }) => position },
  { title: '目標', value: ({ goal }) => goal.text },
  ...scoreColumns('遂行度', 'performance'),
  ...scoreColumns('満足度', 'satisfaction'),
  { title: '重要度', value: ({ goal }) => goal.importance },
  { title: '次の3か月の目標', value: ({ goal }) => (isNextCopmGoal(goal) ? 'はい' : 'いいえ') },
];

function ofGoal(column: Column<ExportedAssessment>): Column<ExportedGoal> {
  return { ...column, value: ({ assessment }) => column.value(assessment) };
}

function openTable<T>(client: SpreadsheetClient, title: string, columns: Column<T>[]) {
  return client.openTab(
    title,
    columns.map((column) => column.title),
    columns.flatMap((column, index) => (column.date ? [index] : [])),
  );
}

const rowsOf = <T>(columns: Column<T>[], items: T[]) => items.map((item) => columns.map((column) => column.value(item)));

/** 完了した回を ID（作成順）に少しずつ読む。並びが変わらないので、行は下に増えていく。 */
async function* readAssessments(env: Env) {
  const previous = alias(assessments, 'previous');
  const previousReport = alias(reports, 'previous_report');
  let after = '';
  for (;;) {
    const rows = await dbFor(env)
      .select({
        id: assessments.id,
        childId: assessments.childId,
        seqNo: assessments.seqNo,
        assessedOn: assessments.assessedOn,
        unlockExt: assessments.unlockExt,
        data: assessments.data,
        reportInput: reports.assessmentInput,
        isLatest: sql<number>`NOT EXISTS (
          SELECT 1 FROM assessments later
          WHERE later.child_id = ${assessments.childId} AND later.status = 'done' AND later.seq_no > ${assessments.seqNo}
        )`,
        memberNumber: children.memberNumber,
        archivedAt: children.archivedAt,
        coachName: coaches.displayName,
        coachEmail: coaches.email,
        previousRow: { assessedOn: previous.assessedOn, unlockExt: previous.unlockExt, data: previous.data },
        previousReportInput: previousReport.assessmentInput,
      })
      .from(assessments)
      .innerJoin(children, eq(children.id, assessments.childId))
      .innerJoin(coaches, eq(coaches.id, assessments.coachId))
      .leftJoin(reports, eq(reports.assessmentId, assessments.id))
      .leftJoin(previous, eq(previous.id, assessments.prevAssessmentId))
      .leftJoin(previousReport, eq(previousReport.assessmentId, previous.id))
      .where(and(eq(assessments.status, 'done'), gt(assessments.id, after)))
      .orderBy(asc(assessments.id))
      .limit(ASSESSMENTS_PER_READ);

    const items: ExportedAssessment[] = [];
    let skipped = 0;
    for (const row of rows) {
      try {
        items.push({
          id: row.id,
          childId: row.childId,
          seqNo: row.seqNo,
          isLatest: Boolean(row.isLatest),
          memberNumber: row.memberNumber,
          archived: row.archivedAt !== null,
          coachName: row.coachName ? formatCoachName(row.coachName) : '',
          coachEmail: row.coachEmail,
          input: confirmedInputOf(row, row.reportInput),
          previousGoals: row.previousRow ? confirmedInputOf(row.previousRow, row.previousReportInput).data.copm : [],
        });
      } catch (caught) {
        // 読めない1件のために全体を止めない。件数はシートにも出す。
        skipped += 1;
        console.error(JSON.stringify({ event: 'analytics_sheet_skipped', assessmentId: row.id, error: describeError(caught) }));
      }
    }
    yield { items, skipped };

    const last = rows.at(-1);
    if (!last || rows.length < ASSESSMENTS_PER_READ) return;
    after = last.id;
  }
}

function infoRows(result: AnalyticsExportResult, now: Date): Cell[][] {
  const updatedAt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'short' }).format(now);
  return [
    ['アセスメントの件数', result.assessments],
    ['目標の件数', result.goals],
    ...(result.skipped > 0 ? [['読み取れず載せていないアセスメントの件数', result.skipped]] : []),
    ['最終更新', updatedAt],
    ['更新のしかた', '毎晩2時に自動で書き直します。メモや集計は、この3つとは別のタブに作ってください。'],
    ['載せている内容', '完了したアセスメントの、レポートに反映した内容です。入力中のものは載りません。'],
    ['2つのタブのつなぎ方', 'アセスメントIDが同じ行が、同じ回の記録です。お子さまごとにまとめるときは、お子さまIDを使います（会員番号は、ごきょうだいで同じことがあります）。'],
    ['実施コーチ', 'その回のレポートを最後に作成・更新したコーチです。'],
    ['前回の点数', '前の回の点数です。1回目は、ツールを使い始める前の点数が入力されていればそれを載せます。新しく立てた目標は空欄です。'],
    ...ENGAGEMENT_AXES.map(({ title, levels }): Cell[] => [
      `${title}（1〜5）`,
      levels.map((level, index) => `${index + 1}：${level}`).join('\n'),
    ]),
  ];
}

export interface AnalyticsExportResult {
  assessments: number;
  goals: number;
  /** 入力を読めず、載せなかった回。 */
  skipped: number;
}

export async function exportAnalytics(
  env: Env,
  client: SpreadsheetClient,
  origin: string,
  now = new Date(),
): Promise<AnalyticsExportResult> {
  const links = linkColumns(origin);
  const assessmentColumns = [...COMMON_COLUMNS, ...links, ...RESULT_COLUMNS];
  const goalColumns = [...COMMON_COLUMNS.map(ofGoal), ...GOAL_COLUMNS, ...links.map(ofGoal)];

  const assessmentTab = await openTable(client, ASSESSMENT_TAB, assessmentColumns);
  const goalTab = await openTable(client, GOAL_TAB, goalColumns);
  const result: AnalyticsExportResult = { assessments: 0, goals: 0, skipped: 0 };

  for await (const { items, skipped } of readAssessments(env)) {
    const goals = items.flatMap((assessment) => assessment.input.data.copm.map((goal, index): ExportedGoal => ({
      assessment,
      goal,
      position: index + 1,
      previous: previousCopmScoresOf(goal, assessment.previousGoals),
    })));
    await assessmentTab.append(rowsOf(assessmentColumns, items));
    await goalTab.append(rowsOf(goalColumns, goals));
    result.assessments += items.length;
    result.goals += goals.length;
    result.skipped += skipped;
  }
  await assessmentTab.finish();
  await goalTab.finish();

  // 最後に書くので、「最終更新」が新しければ全部書き終えている。
  const infoTab = await client.openTab(INFO_TAB, ['項目', '内容']);
  await infoTab.append(infoRows(result, now));
  await infoTab.finish();
  return result;
}

/** 設定がそろっている環境でだけ書き出す。そろっていなければ null。失敗は記録してから投げる。 */
export async function runAnalyticsExport(env: Env): Promise<AnalyticsExportResult | null> {
  const spreadsheetId = env.ANALYTICS_SPREADSHEET_ID?.trim();
  const origin = env.APP_ORIGIN?.trim();
  if (!spreadsheetId || !origin) return null;
  // ローカルの .dev.vars に書いていない値は wrangler.toml の本番の値になる。手元のデータで本番のシートを上書きしない。
  if (env.APP_ENV === 'local' && new URL(origin).hostname !== 'localhost') return null;
  const credentials = serviceAccountOf(env);
  if (!credentials) return null;
  const startedAt = Date.now();
  try {
    const result = await exportAnalytics(env, createSpreadsheetClient(createGoogleSender(credentials), spreadsheetId), origin);
    console.log(JSON.stringify({ event: 'analytics_sheet_exported', ...result, ms: Date.now() - startedAt }));
    return result;
  } catch (caught) {
    console.error(JSON.stringify({ event: 'analytics_sheet_failed', error: describeError(caught), ms: Date.now() - startedAt }));
    throw caught;
  }
}
