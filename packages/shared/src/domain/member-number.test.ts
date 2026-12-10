import { describe, expect, it } from 'vitest';

import { memberNumberSchema } from '../schema/assessment';
import {
  isValidMemberNumberBody,
  matchesMemberNumber,
  memberNumberBody,
  memberNumberFromBody,
  normalizeMemberNumberBody,
} from './member-number';

describe('会員番号の入力', () => {
  it('全角・小文字・空白をそろえ、「CR」ごと貼り付けても二重にしない', () => {
    expect(normalizeMemberNumberBody('１２３４ ５６７８')).toBe('12345678');
    expect(normalizeMemberNumberBody('ab12')).toBe('AB12');
    expect(normalizeMemberNumberBody('CR12345678')).toBe('12345678');
    expect(normalizeMemberNumberBody('ｃｒ0012')).toBe('0012');
  });

  it('続きの部分は英数字だけ、1〜20文字', () => {
    expect(isValidMemberNumberBody('12345678')).toBe(true);
    expect(isValidMemberNumberBody('A1B2')).toBe(true);
    expect(isValidMemberNumberBody('')).toBe(false);
    expect(isValidMemberNumberBody('1234-5678')).toBe(false);
    expect(isValidMemberNumberBody('はると')).toBe(false);
    expect(isValidMemberNumberBody('1'.repeat(20))).toBe(true);
    expect(isValidMemberNumberBody('1'.repeat(21))).toBe(false);
  });

  it('接頭辞をつけて保存し、入力欄には続きだけを戻す', () => {
    expect(memberNumberFromBody('１２３４')).toBe('CR1234');
    expect(memberNumberBody('CR1234')).toBe('1234');
  });

  it('API は接頭辞つきの英数字だけを受け付け、全角・小文字はそろえる', () => {
    expect(memberNumberSchema.parse('cr12345678')).toBe('CR12345678');
    expect(memberNumberSchema.parse('ＣＲ１２３')).toBe('CR123');
    expect(memberNumberSchema.safeParse('12345678').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR').success).toBe(false);
    expect(memberNumberSchema.safeParse('CR1234-5678').success).toBe(false);
    expect(memberNumberSchema.safeParse(`CR${'1'.repeat(21)}`).success).toBe(false);
  });
});

describe('会員番号でのしぼり込み', () => {
  it('一部一致で当て、大文字・小文字と全角・半角を問わない', () => {
    expect(matchesMemberNumber('CR12345678', '3456')).toBe(true);
    expect(matchesMemberNumber('CR12345678', 'cr123')).toBe(true);
    expect(matchesMemberNumber('CR12345678', '３４５')).toBe(true);
    expect(matchesMemberNumber('CR12345678', '999')).toBe(false);
  });

  it('空の入力や英数字の無い入力では当てない', () => {
    expect(matchesMemberNumber('CR12345678', '')).toBe(false);
    expect(matchesMemberNumber('CR12345678', '  ')).toBe(false);
  });
});
