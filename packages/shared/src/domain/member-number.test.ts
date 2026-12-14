import { describe, expect, it } from 'vitest';

import { memberNumberSchema } from '../schema/assessment';
import {
  digitsOfMemberNumberInput,
  isValidMemberNumberBody,
  MEMBER_NUMBER_BODY_PLACEHOLDER,
  MEMBER_NUMBER_PLACEHOLDER,
  matchesMemberNumber,
  memberNumberBody,
  memberNumberFromBody,
  normalizeMemberNumberBody,
} from './member-number';

describe('会員番号の入力', () => {
  it('全角・空白をそろえ、「CR」ごと貼り付けても二重にしない', () => {
    expect(normalizeMemberNumberBody('１２３ ４５')).toBe('12345');
    expect(normalizeMemberNumberBody('CR12345')).toBe('12345');
    expect(normalizeMemberNumberBody('ｃｒ00123')).toBe('00123');
  });

  it('続きの部分は半角数字5桁だけ（先頭の0も含めて5桁）', () => {
    expect(isValidMemberNumberBody('12345')).toBe(true);
    expect(isValidMemberNumberBody('00000')).toBe(true);
    expect(isValidMemberNumberBody('')).toBe(false);
    expect(isValidMemberNumberBody('1234')).toBe(false);
    expect(isValidMemberNumberBody('123456')).toBe(false);
    expect(isValidMemberNumberBody('1234A')).toBe(false);
    expect(isValidMemberNumberBody('123-4')).toBe(false);
    expect(isValidMemberNumberBody('１２３４５')).toBe(false);
  });

  it('入力中の整形は半角数字だけを残す（桁数は数えない）', () => {
    expect(digitsOfMemberNumberInput('１２３４５')).toBe('12345');
    expect(digitsOfMemberNumberInput('CR12345')).toBe('12345');
    expect(digitsOfMemberNumberInput('cr 12-345')).toBe('12345');
    expect(digitsOfMemberNumberInput('ab')).toBe('');
    expect(digitsOfMemberNumberInput('12345678')).toBe('12345678');
  });

  it('接頭辞をつけて保存し、入力欄には続きだけを戻す', () => {
    expect(memberNumberFromBody('１２３４５')).toBe('CR12345');
    expect(memberNumberBody('CR12345')).toBe('12345');
  });

  it('仮の番号は CR00000', () => {
    expect(MEMBER_NUMBER_PLACEHOLDER).toBe('CR00000');
    expect(MEMBER_NUMBER_BODY_PLACEHOLDER).toBe('00000');
    expect(memberNumberSchema.parse(MEMBER_NUMBER_PLACEHOLDER)).toBe('CR00000');
  });

  it('API は「CR」＋半角数字5桁だけを受け付け、全角・小文字はそろえる', () => {
    expect(memberNumberSchema.parse('cr12345')).toBe('CR12345');
    expect(memberNumberSchema.parse('ＣＲ１２３４５')).toBe('CR12345');
    expect(memberNumberSchema.safeParse('12345').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR1234').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR123456').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR12345678').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR1234A').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR12-45').success).toBe(false);
  });
});

describe('会員番号でのしぼり込み', () => {
  it('一部一致で当て、大文字・小文字と全角・半角を問わない', () => {
    expect(matchesMemberNumber('CR12345', '234')).toBe(true);
    expect(matchesMemberNumber('CR12345', 'cr123')).toBe(true);
    expect(matchesMemberNumber('CR12345', '３４５')).toBe(true);
    expect(matchesMemberNumber('CR12345', '999')).toBe(false);
  });

  it('空の入力や英数字の無い入力では当てない', () => {
    expect(matchesMemberNumber('CR12345', '')).toBe(false);
    expect(matchesMemberNumber('CR12345', '  ')).toBe(false);
  });
});
