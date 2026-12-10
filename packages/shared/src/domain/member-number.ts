/*
 * 会員番号（他の台帳と突き合わせるための外部ID）。いまは予約システム（ChoiceReserve）の番号で、「CR」に英数字が続く。
 * 将来は内製の基盤システムのIDに切り替える想定なので、保存は接頭辞まで含めた全体で持ち、接頭辞の決まりはここに集める。
 * 兄弟で同じ番号を使うことがあるため、重複は許す。
 */

/** いまの会員番号の接頭辞。入力欄では欄の外に固定で見せ、続きだけを入力させる。 */
export const MEMBER_NUMBER_PREFIX = 'CR';

/** 接頭辞に続く部分の最大文字数。 */
export const MEMBER_NUMBER_BODY_MAX_LENGTH = 20;

/** 会員番号を入れる前に登録していたお子さまに一律で入れた仮の番号（マイグレーション 0008）。 */
export const MEMBER_NUMBER_PLACEHOLDER = 'CR00000000';

const MEMBER_NUMBER_BODY_PATTERN = new RegExp(`^[0-9A-Z]{1,${MEMBER_NUMBER_BODY_MAX_LENGTH}}$`);

/** 全角の英数字を半角に、小文字を大文字にそろえ、空白を落とす。 */
export function normalizeMemberNumber(value: string): string {
  return value.normalize('NFKC').replace(/\s/g, '').toUpperCase();
}

/**
 * 入力欄（接頭辞の続き）の値をそろえる。番号を「CR」ごと貼り付けても二重にならないよう、先頭の「CR」は落とす。
 * 英数字以外は残し、isValidMemberNumberBody で知らせる（黙って消すと、打ち間違いに気づけないため）。
 */
export function normalizeMemberNumberBody(value: string): string {
  const normalized = normalizeMemberNumber(value);
  return normalized.startsWith(MEMBER_NUMBER_PREFIX) ? normalized.slice(MEMBER_NUMBER_PREFIX.length) : normalized;
}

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

export const MEMBER_NUMBER_FORMAT_MESSAGE = `会員番号は「${MEMBER_NUMBER_PREFIX}」に続けて英数字${MEMBER_NUMBER_BODY_MAX_LENGTH}文字以内で入力してください。`;

/**
 * しぼり込みの入力が会員番号の一部に当たるか（「1234」でも「cr1234」でも当てる）。
 * 兄弟で同じ番号を使うことがあるので、当たるお子さまは複数になりうる。
 */
export function matchesMemberNumber(memberNumber: string, query: string): boolean {
  const normalized = normalizeMemberNumber(query);
  return normalized.length > 0 && memberNumber.includes(normalized);
}
