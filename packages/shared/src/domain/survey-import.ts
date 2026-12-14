import { COPM_MAX, COPM_RECORD_MAX, WANT_ITEMS, wantById, wantToGoalText, type WantId, type WantItem } from '../master/goals';
import {
  SURVEY_COLUMN_COUNT,
  SURVEY_COPY_RANGE,
  SURVEY_TROUBLE_COLUMNS,
  SURVEY_WANT_COLUMNS,
} from '../master/survey-form';
import { formerTextPairs } from '../master/former-texts';
import { TROUBLE_CATEGORIES, TROUBLE_FORMER_TEXTS, type TroubleCategory } from '../master/troubles';
import { emptyCopmGoal, isNextCopmGoal, type AssessmentData } from '../schema/assessment';

/**
 * チェックボックスの回答の区切り。Googleフォームは選んだ選択肢を「, 」でつないで1つのセルに入れる。
 * マスタの文言には含まれない（survey-import.test.ts で確かめている）。
 */
const CHOICE_SEPARATOR = ',';

export interface SurveyAnswers {
  /** マスタの文言（保存値）。 */
  troubles: string[];
  /** できるようになりたいことの id（回答シートの並び）。仮の文言に直して目標（COPM）の文言として入れ、行に候補として持たせる。 */
  wants: WantId[];
}

/** 回答にはあったが取り込まない値。取り込む前にコーチへ見せる。 */
export interface SurveySkipped {
  /** マスタの文言と一致しなかったお困りごと。 */
  troubles: string[];
  /** マスタの文言と一致しなかったできるようになりたいこと。 */
  wants: string[];
  /** 目標の記録の上限（8つ）を超えたできるようになりたいこと（仮の文言）。 */
  overLimit: string[];
}

export interface SurveyResponse {
  answers: SurveyAnswers;
  skipped: SurveySkipped;
}

export type SurveyParseResult = ({ ok: true } & SurveyResponse) | { ok: false; error: string };

/**
 * タブ区切りの表として読む。スプレッドシートからのコピーは、改行・タブ・引用符を含むセルだけ "…" で囲まれる。
 * 引用符はセルの先頭にあるときだけ囲みとして扱う（文中の " はそのまま残す）。
 */
function parseTabSeparated(text: string): string[][] {
  const source = text.replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let atCellStart = true;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char !== '"') {
        cell += char;
      } else if (source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = false;
      }
      continue;
    }
    if (char === '"' && atCellStart) {
      quoted = true;
      atCellStart = false;
      continue;
    }
    if (char === '\t' || char === '\n') {
      row.push(cell);
      cell = '';
      atCellStart = true;
      if (char === '\n') {
        rows.push(row);
        row = [];
      }
      continue;
    }
    cell += char;
    atCellStart = false;
  }
  row.push(cell);
  rows.push(row);
  return rows
    .map((cells) => cells.map((value) => value.trim()))
    .filter((cells) => cells.some(Boolean));
}

function splitChoices(cell: string): string[] {
  return [...new Set(cell.split(CHOICE_SEPARATOR).map((value) => value.trim()).filter(Boolean))];
}

// フォームの選択肢を作るときの全角・半角や空白の違いは吸収する。
function normalize(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '');
}

const TROUBLE_BY_TEXT = new Map<string, { text: string; category: TroubleCategory['id'] }>(
  TROUBLE_CATEGORIES.flatMap((category) => category.items.map((item) => [normalize(item.text), { text: item.text, category: category.id }])),
);
// フォームの選択肢を変える前の回答も読めるよう、お困りごとの過去の文言でも引き、今の文言で取り込む（AGENTS.md §6）。
for (const { former, current } of formerTextPairs(TROUBLE_FORMER_TEXTS)) {
  const trouble = TROUBLE_BY_TEXT.get(normalize(current));
  if (trouble) TROUBLE_BY_TEXT.set(normalize(former), trouble);
}
// フォームの選択肢は、目標欄に入れる仮の文言（言い切り）にしてある（2026-11-17）。元の文言（「〜たい」）の回答も受ける。
const WANT_BY_TEXT = new Map<string, WantItem>(WANT_ITEMS.flatMap((item) => [
  [normalize(item.text), item],
  [normalize(wantToGoalText(item.text)), item],
]));

/**
 * 事前アンケートの回答シートからコピーした1人分の9つのセル（SURVEY_TROUBLE_COLUMNS → SURVEY_WANT_COLUMNS の順）を読み取る。
 * 回答が空のセルは「回答なし」として扱う（取り込み先の欄に触らない）。
 */
export function parseSurveyRow(text: string): SurveyParseResult {
  const rows = parseTabSeparated(text);
  if (!rows.length) return { ok: false, error: `回答が見つかりません。お子さまの行の${SURVEY_COPY_RANGE}をコピーしてください。` };
  // 別のお子さまの回答を混ぜないよう、1人分だけを受ける。
  if (rows.length > 1) return { ok: false, error: '回答は1人分（1行）だけを貼り付けてください。' };
  const row = rows[0]!;
  // 列の数が違うと、どのセルがどの設問か分からない。
  if (row.length !== SURVEY_COLUMN_COUNT) {
    return { ok: false, error: `${SURVEY_COPY_RANGE}をコピーしてください（貼り付けたセルは${row.length}個です）。` };
  }
  const troubleCells = row.slice(0, SURVEY_TROUBLE_COLUMNS.length);
  const wantCells = row.slice(SURVEY_TROUBLE_COLUMNS.length);

  const skipped: SurveySkipped = { troubles: [], wants: [], overLimit: [] };
  // 選択肢がほかの設問の列にあれば、9つのセルを選ぶ位置がずれている。
  let misplaced = false;

  const troubles: string[] = [];
  SURVEY_TROUBLE_COLUMNS.forEach((column, index) => {
    for (const value of splitChoices(troubleCells[index]!)) {
      const key = normalize(value);
      const trouble = TROUBLE_BY_TEXT.get(key);
      if (trouble ? trouble.category !== column.category : WANT_BY_TEXT.has(key)) {
        misplaced = true;
      } else if (!trouble) {
        skipped.troubles.push(value);
      } else if (!troubles.includes(trouble.text)) {
        troubles.push(trouble.text);
      }
    }
  });

  // できるようになりたいことは目標の行に入れるため、目標の記録の上限（8つ）まで。先に並んでいるもの（運動→学習→生活→気持ち・対人）を残す。
  // 設問が区分ごとに分かれ、フォームでは合計の数を制限できないため、超えた分はコーチに知らせて運用で選び直してもらう（2026-11-17）。
  const wants: WantId[] = [];
  SURVEY_WANT_COLUMNS.forEach((column, index) => {
    for (const value of splitChoices(wantCells[index]!)) {
      const key = normalize(value);
      const want = WANT_BY_TEXT.get(key);
      if (want ? want.group !== column.group : TROUBLE_BY_TEXT.has(key)) {
        misplaced = true;
      } else if (!want) {
        skipped.wants.push(value);
      } else if (wants.includes(want.id)) {
        // 同じ選択肢が重なっても1行にする。
      } else if (wants.length >= COPM_RECORD_MAX) {
        skipped.overLimit.push(wantToGoalText(want.text));
      } else {
        wants.push(want.id);
      }
    }
  });

  if (misplaced) return { ok: false, error: `セルの位置がずれています。${SURVEY_COPY_RANGE}をコピーしてください。` };
  return { ok: true, answers: { troubles, wants }, skipped };
}

export function hasSurveyAnswers(answers: SurveyAnswers): boolean {
  return Boolean(answers.troubles.length || answers.wants.length);
}

/** 目標欄に入れる行の文言と候補。選んだ項目を仮の文言に直し、候補（wantId）を持たせる。 */
export function surveyGoals(answers: SurveyAnswers): { text: string; wantId: WantId }[] {
  return answers.wants.flatMap((id) => {
    const item = wantById(id);
    return item ? [{ text: wantToGoalText(item.text), wantId: item.id }] : [];
  });
}

/** 目標欄に入れる文言（取り込む前にコーチへ見せる）。 */
export function surveyGoalTexts(answers: SurveyAnswers): string[] {
  return surveyGoals(answers).map(({ text }) => text);
}

export type SurveyReplacedField = 'troubles';

const sameSet = (first: readonly string[], second: readonly string[]) => (
  first.length === second.length && first.every((value) => second.includes(value))
);

/** 取り込むと置き換わる、いまの入力（取り込む前にコーチへ知らせる）。 */
export function surveyReplacedFields(data: AssessmentData, answers: SurveyAnswers): SurveyReplacedField[] {
  const replaced: SurveyReplacedField[] = [];
  if (answers.troubles.length && data.troubles.length && !sameSet(data.troubles, answers.troubles)) replaced.push('troubles');
  return replaced;
}

export interface SurveyApplyResult {
  data: AssessmentData;
  /** 目標欄に空きがなく入れられなかった文言。 */
  goalsNotAdded: string[];
  /** 次の3か月の目標が上限（4つ）に達していたため、選ばずに足した文言。コーチが取り込んだあとで選び直す。 */
  goalsNotNext: string[];
}

/**
 * 回答を入力に反映する。回答があった欄は置き換え、回答が無かった欄には触らない（コーチの手入力を消さない）。
 * 目標は、同じ文言の行が無いものだけを空き行に足す（コーチが入れた目標を消さないため）。
 */
export function applySurveyAnswers(data: AssessmentData, answers: SurveyAnswers): SurveyApplyResult {
  const next: AssessmentData = { ...data };
  if (answers.troubles.length) next.troubles = [...answers.troubles];

  const copm = [...data.copm];
  const goalsNotAdded: string[] = [];
  const goalsNotNext: string[] = [];
  for (const { text, wantId } of surveyGoals(answers)) {
    if (copm.some((goal) => goal.text === text)) continue;
    if (copm.length >= COPM_RECORD_MAX) {
      goalsNotAdded.push(text);
      continue;
    }
    const goal = emptyCopmGoal(text, wantId);
    if (copm.filter(isNextCopmGoal).length < COPM_MAX) {
      copm.push(goal);
      continue;
    }
    copm.push({ ...goal, continueNext: false });
    goalsNotNext.push(text);
  }
  next.copm = copm;
  return { data: next, goalsNotAdded, goalsNotNext };
}
