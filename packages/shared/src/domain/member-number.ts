/*
 * 会員番号（他の台帳と突き合わせるための外部ID）。いまは予約システム（ChoiceReserve）の番号で、「CR」に半角数字が続く。
 * 桁数は決めない（ChoiceReserve の仕様が分からず、4桁や7桁の番号もありうるため。2026-12-20 PdM 確認）。
 * 将来は内製の基盤システムのIDに切り替える想定なので、保存は接頭辞まで含めた全体で持ち、接頭辞と文字の決まりはここに集める。
 * 兄弟で同じ番号を使うことがあるため、重複は許す。
 */

/** いまの会員番号の接頭辞。入力欄では欄の外に固定で見せ、続きだけを入力させる。 */
export const MEMBER_NUMBER_PREFIX = 'CR';

/**
 * 接頭辞に続く半角数字の最大桁数。仕様の桁数ではなく、長すぎる貼り付けなどの入力ミスを止めるための上限
 * （実際の番号はこれよりずっと短い）。DB のトリガー（0009）が許す長さ（32文字）にも収まる。
 */
export const MEMBER_NUMBER_BODY_MAX_LENGTH = 20;

/** 番号がわからないときに入れる、接頭辞の続きの仮の値。登録欄の既定値でもある。 */
export const MEMBER_NUMBER_BODY_PLACEHOLDER = '00000';

/** 会員番号を入れる前に登録していたお子さまや、番号がわからないお子さまに入れる仮の番号（マイグレーション 0010）。 */
export const MEMBER_NUMBER_PLACEHOLDER = `${MEMBER_NUMBER_PREFIX}${MEMBER_NUMBER_BODY_PLACEHOLDER}`;

const MEMBER_NUMBER_BODY_PATTERN = new RegExp(`^[0-9]{1,${MEMBER_NUMBER_BODY_MAX_LENGTH}}$`);

/** 全角の英数字を半角に、小文字を大文字にそろえ、空白を落とす。 */
export function normalizeMemberNumber(value: string): string {
  return value.normalize('NFKC').replace(/\s/g, '').toUpperCase();
}

/**
 * 入力欄（接頭辞の続き）の値をそろえる。番号を「CR」ごと貼り付けても二重にならないよう、先頭の「CR」は落とす。
 * 数字以外はここでは残す（保存前の確認 isValidMemberNumberBody で止める）。入力中に消すのは digitsOfMemberNumberInput。
 */
export function normalizeMemberNumberBody(value: string): string {
  const normalized = normalizeMemberNumber(value);
  return normalized.startsWith(MEMBER_NUMBER_PREFIX) ? normalized.slice(MEMBER_NUMBER_PREFIX.length) : normalized;
}

/**
 * 入力欄に打った・貼り付けた値から、半角数字だけを取り出す（全角数字は半角にそろえ、「CR」・空白・ハイフンなどは落とす）。
 * 数字だけに絞るための入力中の整形で、桁数の確認は呼び出し側（入力欄の上限・isValidMemberNumberBody）で行う。
 */
export function digitsOfMemberNumberInput(value: string): string {
  return normalizeMemberNumberBody(value).replace(/[^0-9]/g, '');
}

/** 接頭辞の続きが半角数字だけで、1桁以上・上限以下か。 */
export function isValidMemberNumberBody(body: string): boolean {
  return MEMBER_NUMBER_BODY_PATTERN.test(body);
}

/** 入力欄の値から、保存する会員番号（接頭辞つき）を作る。 */
export function memberNumberFromBody(body: string): string {
  return `${MEMBER_NUMBER_PREFIX}${normalizeMemberNumberBody(body)}`;
}

/** 保存した会員番号から、入力欄に入れる続きの部分を取り出す。 */
export function memberNumberBody(memberNumber: string): string {
  return memberNumber.startsWith(MEMBER_NUMBER_PREFIX) ? memberNumber.slice(MEMBER_NUMBER_PREFIX.length) : memberNumber;
}

/** 接頭辞つきの会員番号として正しいか（normalizeMemberNumber でそろえた値を渡す）。 */
export function isValidMemberNumber(value: string): boolean {
  return value.startsWith(MEMBER_NUMBER_PREFIX) && isValidMemberNumberBody(value.slice(MEMBER_NUMBER_PREFIX.length));
}

export const MEMBER_NUMBER_FORMAT_MESSAGE = `会員番号は「${MEMBER_NUMBER_PREFIX}」に続けて半角数字で入力してください（${MEMBER_NUMBER_BODY_MAX_LENGTH}桁まで）。`;

/**
 * しぼり込みの入力が会員番号の一部に当たるか（「1234」でも「cr1234」でも当てる）。
 * 兄弟で同じ番号を使うことがあるので、当たるお子さまは複数になりうる。
 */
export function matchesMemberNumber(memberNumber: string, query: string): boolean {
  const normalized = normalizeMemberNumber(query);
  return normalized.length > 0 && memberNumber.includes(normalized);
}
