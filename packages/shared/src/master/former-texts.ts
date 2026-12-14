/**
 * 文言そのものを保存値にしている選択肢（お困りごと・見えた動作）の、過去の文言の読み替え。
 *
 * 保存済みの入力（assessments.data・reports.assessment_input）には、選んだときの文言がそのまま入っている。
 * マスタの文言を変えると、過去の記録が今の選択肢に当たらず読めなくなるため、変える前の文言を
 * その項目の `formerTexts` に残し、読むとき・保存するときに今の文言へ置き換える（2026-12-11）。
 * DB を一括で書き換える移行は要らない（次に保存したときに今の文言で保存し直される）。
 *
 * 文言を変えるときの手順は AGENTS.md §6「選択肢の文言を変えるとき」。
 * 置き換えでは済まない変更（1つを2つに分ける・項目の廃止・文言は同じで意味を変える）は、
 * この仕組みでは扱えないので、PdM と移行方針を決めてから行う。
 */

/** 文言を保存値にしている選択肢。`formerTexts` は変える前の文言（古い順でなくてよい）。 */
export interface WordedChoice {
  readonly text: string;
  readonly formerTexts?: readonly string[];
}

/** その選択肢の過去の文言（無ければ空）。 */
export function formerTextsOf(choice: WordedChoice): readonly string[] {
  return choice.formerTexts ?? [];
}

/** 過去の文言 → 今の文言。 */
export type FormerTextMap = ReadonlyMap<string, string>;

/**
 * 過去の文言 → 今の文言 の対応を作る。
 * 過去の文言が今の文言のどれかと同じ、または2つの項目に重なる場合は、どちらに読むか決められないのでマスタの誤りとして止める。
 */
export function buildFormerTextMap(choices: readonly WordedChoice[], label: string): FormerTextMap {
  const currentTexts = new Set(choices.map((choice) => choice.text));
  const map = new Map<string, string>();
  for (const choice of choices) {
    for (const former of formerTextsOf(choice)) {
      if (currentTexts.has(former)) {
        throw new Error(`${label}の過去の文言が、今の選択肢の文言と同じです: ${former}`);
      }
      const already = map.get(former);
      if (already !== undefined && already !== choice.text) {
        throw new Error(`${label}の過去の文言が、2つの項目に重なっています: ${former}`);
      }
      map.set(former, choice.text);
    }
  }
  return map;
}

/**
 * 選ばれた文言の並びを今の文言にそろえる。並びは保ち、置き換えたことで生じた重なりは先のものだけ残す
 * （2つの項目を1つにまとめたとき、両方を選んでいた回があるため）。
 * 置き換えと関係のない重なり（同じ今の文言が2つ）は残し、この後の検証で止める（画面の不具合に気づけるように）。
 * 文字列でない値はそのまま返す（形の誤りは、この後の検証で止める）。
 */
export function canonicalizeTexts<T>(values: readonly T[], map: FormerTextMap): (T | string)[] {
  const result: (T | string)[] = [];
  // 過去の文言から置き換えた今の文言。
  const replaced = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') {
      result.push(value);
      continue;
    }
    const current = map.get(value);
    if (current === undefined) {
      if (!replaced.has(value)) result.push(value);
      continue;
    }
    if (!result.includes(current)) result.push(current);
    replaced.add(current);
  }
  return result;
}

/** 過去の文言と今の文言の組（テストで、過去の文言の保存データが読めることを確かめるため）。 */
export function formerTextPairs(map: FormerTextMap): { former: string; current: string }[] {
  return [...map].map(([former, current]) => ({ former, current }));
}
