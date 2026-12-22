import { z } from 'zod';

import { GRADE_CHOICES, GRADES, GRADUATED, type GradeChoice } from '../master/grades';
import { childCreateRequestSchema, genderSchema, honorificSchema, type ChildCreateRequest } from '../schema/assessment';
import { displayNameSchema } from '../schema/coach';
import type { ChildBulkImportRequest, CoachBulkImportRequest } from '../schema/maintenance';
import { MEMBER_NUMBER_FORMAT_MESSAGE, MEMBER_NUMBER_PLACEHOLDER, MEMBER_NUMBER_PREFIX, normalizeMemberNumber } from './member-number';
import { honorificLabel } from './report-file';

/*
 * サービス開始時の一括登録（docs/bulk-import.md）。スプレッドシートから書き出した CSV のセルの値を、登録の入力にそろえる。
 * 表記のゆれ（「くん」と「kun」、「小学1年生」「小1」「e1」、「2025/4」「2025年4月」など）はここで吸収し、
 * 値そのものは画面からの登録と同じスキーマ（childCreateRequestSchema・displayNameSchema）で確かめる。
 * エラーの文は、CSV を直す人がそのまま読める日本語にする（取り込みのスクリプトが行番号を添えて出す）。
 */

/** 1人のお子さまに書ける、オーナーのほかの担当の人数。保守用API の1回のリクエストのクエリ数を抑えるため。 */
export const BULK_IMPORT_MAX_MEMBER_EMAILS = 5;

export type BulkImportParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** 比べるためのキー。全角・半角と空白の違い、英字の大文字・小文字を問わない。 */
function aliasKey(value: string): string {
  return value.normalize('NFKC').replace(/\s/g, '').toLowerCase();
}

function aliasMap<T extends string>(entries: [string, T][]): Map<string, T> {
  return new Map(entries.map(([alias, value]) => [aliasKey(alias), value]));
}

const HONORIFIC_ALIASES = aliasMap(honorificSchema.options.flatMap((code) => [
  [code, code] as [string, typeof code],
  [honorificLabel(code), code] as [string, typeof code],
]));

// 画面の表記（男の子・女の子・選ばない）と、よくある略し方。空欄は「選ばない」。
const GENDER_ALIASES = aliasMap<z.infer<typeof genderSchema>>([
  ['boy', 'boy'], ['男の子', 'boy'], ['男', 'boy'],
  ['girl', 'girl'], ['女の子', 'girl'], ['女', 'girl'],
  ['unspecified', 'unspecified'], ['選ばない', 'unspecified'], ['', 'unspecified'],
]);

const SHORT_SCHOOL_NAMES: Record<string, string> = { e: '小', j: '中', h: '高' };

// 学年の表示名（小学1年生）・目安の年齢つき（小学1年生（6〜7歳）。画面の表記で、サービス開始時のシートもこの形）・
// 「生」を省いた形（小学1年）・略し方（小1）・コード（e1）。年齢は目安どおりのときだけ受ける（ほかの学年と取り違えないため）。
// 画面と同じく高校卒業以上も選べる。
const GRADE_ALIASES = aliasMap<GradeChoice>(GRADE_CHOICES.flatMap((grade) => {
  const aliases: [string, GradeChoice][] = [
    [grade.code, grade.code],
    [grade.name, grade.code],
    [`${grade.name}（${grade.ageHint}）`, grade.code],
  ];
  if (grade.name.endsWith('生')) aliases.push([grade.name.slice(0, -1), grade.code]);
  const school = SHORT_SCHOOL_NAMES[grade.code.charAt(0)];
  if (school) aliases.push([`${school}${grade.code.slice(1)}`, grade.code]);
  return aliases;
}).concat(gradeRangeEdgeAliases()));

/**
 * サービス開始時のシートの、ツールの学年の外の値。「2歳以下」は年少として登録し、翌年4月以降にコーチが状況に応じて学年を直す。
 * 「19歳以上」は高校卒業以上（2026-12-23 ユーザー判断）。
 */
function gradeRangeEdgeAliases(): [string, GradeChoice][] {
  const youngest = GRADES[0];
  if (!youngest) return [];
  return [['2歳以下', youngest.code], ['19歳以上', GRADUATED.code]];
}

/** 「2025-04」「2025/4」「2025/4/1」「2025年4月」「2025年4月1日」を「2025-04」にそろえる。そろえられない値はそのまま返す。 */
function monthOfCell(value: string): string {
  const compact = value.normalize('NFKC').replace(/\s/g, '');
  const match = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(compact) ?? /^(\d{4})年(\d{1,2})月(?:\d{1,2}日)?$/.exec(compact);
  return match ? `${match[1]}-${match[2]!.padStart(2, '0')}` : compact;
}

/** 数字だけなら接頭辞の「CR」を補う（スプレッドシートが数字だけで持っていることがあるため）。 */
function memberNumberOfCell(value: string): string {
  const normalized = normalizeMemberNumber(value);
  return /^\d+$/.test(normalized) ? `${MEMBER_NUMBER_PREFIX}${normalized}` : normalized;
}

export function normalizeEmail(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}

const emailSchema = z.string().email();

function isEmail(value: string): boolean {
  return emailSchema.safeParse(value).success;
}

/** 1つのセルに並べたメールアドレスを分ける。区切りは空白・改行・カンマ・セミコロン・読点のどれでもよい。 */
function emailsOfCell(value: string): string[] {
  return [...new Set(value.normalize('NFKC').split(/[\s,;、]+/).map(normalizeEmail).filter((email) => email.length > 0))];
}

/** お子さま1行分の CSV のセル（保守用API で送る形）。値は書き出したまま（前後の空白・全角もそのまま）でよい。 */
export type ChildBulkImportCells = ChildBulkImportRequest['children'][number];

export interface ChildBulkImportEntry {
  child: ChildCreateRequest;
  ownerEmail: string;
  /** オーナーを除き、重なりを除いたもの。 */
  memberEmails: string[];
}

const CHILD_FIELD_MESSAGES: Record<keyof ChildCreateRequest, string> = {
  memberNumber: MEMBER_NUMBER_FORMAT_MESSAGE,
  name: 'お名前は1〜30文字で入れてください。',
  honorific: '敬称は くん・ちゃん・さん のどれかにしてください。',
  gender: '性別は 男の子・女の子・選ばない（空欄）のどれかにしてください。',
  gradeCode: '学年は 年少〜高校3年生か高校卒業以上（例：小学1年生・小1）で入れてください。',
  joinedMonth: '入会月は「2025-04」のように年と月で入れてください。',
};

export function parseChildBulkImportCells(cells: ChildBulkImportCells): BulkImportParseResult<ChildBulkImportEntry> {
  const errors: string[] = [];
  const memberNumber = memberNumberOfCell(cells.memberNumber);
  const parsed = childCreateRequestSchema.safeParse({
    memberNumber,
    name: cells.name,
    honorific: HONORIFIC_ALIASES.get(aliasKey(cells.honorific)) ?? cells.honorific,
    gender: GENDER_ALIASES.get(aliasKey(cells.gender)) ?? cells.gender,
    gradeCode: GRADE_ALIASES.get(aliasKey(cells.grade)) ?? cells.grade,
    joinedMonth: monthOfCell(cells.joinedMonth),
  });
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map((issue) => issue.path[0] as keyof ChildCreateRequest));
    for (const field of Object.keys(CHILD_FIELD_MESSAGES) as (keyof ChildCreateRequest)[]) {
      if (!fields.has(field)) continue;
      errors.push(field === 'memberNumber' && memberNumber === ''
        ? `会員番号が空です。番号がわからないお子さまは ${MEMBER_NUMBER_PLACEHOLDER}（仮の番号）を入れてください。`
        : CHILD_FIELD_MESSAGES[field]);
    }
  }

  const ownerEmail = normalizeEmail(cells.ownerEmail);
  if (ownerEmail === '') errors.push('オーナーのメールアドレスが空です。');
  else if (!isEmail(ownerEmail)) errors.push(`オーナーのメールアドレス「${ownerEmail}」の形が正しくありません。`);

  const memberEmails = emailsOfCell(cells.memberEmails).filter((email) => email !== ownerEmail);
  const invalidMembers = memberEmails.filter((email) => !isEmail(email));
  if (invalidMembers.length > 0) errors.push(`ほかの担当のメールアドレス「${invalidMembers.join('」「')}」の形が正しくありません。`);
  if (memberEmails.length > BULK_IMPORT_MAX_MEMBER_EMAILS) {
    errors.push(`ほかの担当は${BULK_IMPORT_MAX_MEMBER_EMAILS}名までにしてください（それより多いときは、取り込んだあとに管理画面で足してください）。`);
  }

  if (errors.length > 0 || !parsed.success) return { ok: false, error: errors.join(' ') };
  return { ok: true, value: { child: parsed.data, ownerEmail, memberEmails } };
}

/** コーチ1行分（保守用API で送る形）。ID はメニュー構築サイト（Supabase）のユーザーID で、取り込みのスクリプトがメールアドレスから引いて入れる。 */
export type CoachBulkImportCells = CoachBulkImportRequest['coaches'][number];

export interface CoachBulkImportEntry {
  id: string;
  email: string;
  /** 表示名の指定。空欄なら null（登録済みのコーチの表示名を変えない）。 */
  displayName: string | null;
}

const coachIdSchema = z.string().uuid();

export function parseCoachBulkImportCells(cells: CoachBulkImportCells): BulkImportParseResult<CoachBulkImportEntry> {
  const errors: string[] = [];
  const id = cells.id.trim();
  if (!coachIdSchema.safeParse(id).success) errors.push('メニュー構築サイトのユーザーIDの形が正しくありません。');

  const email = normalizeEmail(cells.email);
  if (!isEmail(email)) errors.push(`メールアドレス「${email}」の形が正しくありません。`);

  // 空欄は「指定なし」。「コーチ」だけなどは、指定したが表示名が空になるので誤りにする。
  let displayName: string | null = null;
  if (cells.displayName.trim() !== '') {
    const parsed = displayNameSchema.safeParse(cells.displayName);
    if (parsed.success) displayName = parsed.data;
    else errors.push(parsed.error.issues[0]?.message ?? '表示名を確かめてください。');
  }

  if (errors.length > 0) return { ok: false, error: errors.join(' ') };
  return { ok: true, value: { id, email, displayName } };
}
