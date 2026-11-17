import type { WantItem } from './goals';
import type { TroubleCategory } from './troubles';

/**
 * 事前アンケート（Googleフォーム）の回答シートから、コーチがコピーして貼り付ける9つのセル（左から）。
 * お困りごとはカテゴリ（A〜E）ごとの5問、できるようになりたいことは区分ごとの4問で、どれもチェックボックス（2026-11-17 確定）。
 * 回答シートにはほかの設問やメールアドレスもあるが、量が多く個人情報も含むため、この9つのセルだけをコピーしてもらう。
 * label はフォームの設問名（取り込みの案内とエラーに出す）。category・group はその列に並ぶ選択肢の区分で、列のずれを見つけるのに使う。
 *
 * 選択肢の文言は、お困りごとはマスタの文言、できるようになりたいことは目標欄に入れる仮の文言（言い切り）とそろえてある（文言で照合するため）。
 * ご家庭のお困り度の設問（2026-10-21）と、できるようになりたいことの自由記載（2026-11-17）は取り込まない。
 */
export const SURVEY_TROUBLE_COLUMNS = [
  { label: '①学習・見る・手を使う', category: 'A' },
  { label: '②落ち着き・切り替え', category: 'B' },
  { label: '③姿勢・身体の使い方', category: 'C' },
  { label: '④運動・手先の不器用さ', category: 'D' },
  { label: '⑤日常生活・生活習慣', category: 'E' },
] as const satisfies readonly { label: string; category: TroubleCategory['id'] }[];

/** できるようになりたいことの列。この順（運動→学習→生活→気持ち・対人）に目標の行へ入れる。 */
export const SURVEY_WANT_COLUMNS = [
  { label: '①運動面', group: '運動' },
  { label: '②学習面', group: '学習' },
  { label: '③生活', group: '生活' },
  { label: '④気持ち・対人', group: '気持ち・対人' },
] as const satisfies readonly { label: string; group: WantItem['group'] }[];

export const SURVEY_COLUMN_COUNT = SURVEY_TROUBLE_COLUMNS.length + SURVEY_WANT_COLUMNS.length;

/** コピーしてもらう範囲（取り込みの案内とエラーの文言に使う）。 */
export const SURVEY_COPY_RANGE = `「${SURVEY_TROUBLE_COLUMNS[0].label}」から「${SURVEY_WANT_COLUMNS[3].label}」までの${SURVEY_COLUMN_COUNT}つのセル`;
