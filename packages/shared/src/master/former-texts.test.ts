import { describe, expect, it } from 'vitest';

import { buildFormerTextMap, canonicalizeTexts, formerTextPairs } from './former-texts';

describe('選択肢の過去の文言の読み替え', () => {
  it('言い回しを変えた項目は、過去の文言を今の文言に置き換える。並びは保ち、知らない文言はそのまま返す', () => {
    const map = buildFormerTextMap([
      { text: '今の文言A', formerTexts: ['前の文言A'] },
      { text: '文言B' },
    ], 'テスト');
    expect(canonicalizeTexts(['文言B', '前の文言A', 'マスタにない文言'], map)).toEqual(['文言B', '今の文言A', 'マスタにない文言']);
  });

  it('何度か変えた項目は、どの過去の文言からも今の文言に置き換える', () => {
    const map = buildFormerTextMap([{ text: '3つ目の文言', formerTexts: ['1つ目の文言', '2つ目の文言'] }], 'テスト');
    expect(canonicalizeTexts(['1つ目の文言'], map)).toEqual(['3つ目の文言']);
    expect(canonicalizeTexts(['2つ目の文言'], map)).toEqual(['3つ目の文言']);
  });

  it('2つの項目を1つにまとめた場合、両方を選んでいた回は1つにする', () => {
    const map = buildFormerTextMap([{ text: 'まとめた文言', formerTexts: ['元の文言A', '元の文言B'] }], 'テスト');
    expect(canonicalizeTexts(['元の文言A', '別の項目', '元の文言B'], map)).toEqual(['まとめた文言', '別の項目']);
    // 今の文言と過去の文言の両方が入っていても（古い画面と新しい画面で続けて保存した場合など）1つにする。
    expect(canonicalizeTexts(['まとめた文言', '元の文言A'], map)).toEqual(['まとめた文言']);
    expect(canonicalizeTexts(['元の文言A', 'まとめた文言'], map)).toEqual(['まとめた文言']);
  });

  it('置き換えと関係のない重なり（同じ今の文言が2つ）は残す（この後の検証で止め、画面の不具合に気づけるように）', () => {
    const map = buildFormerTextMap([{ text: '今の文言', formerTexts: ['前の文言'] }, { text: 'ほか' }], 'テスト');
    expect(canonicalizeTexts(['ほか', 'ほか'], map)).toEqual(['ほか', 'ほか']);
  });

  it('文字列でない値はそのまま返す（形の誤りは後の検証で止める）', () => {
    const map = buildFormerTextMap([{ text: '今の文言', formerTexts: ['前の文言'] }], 'テスト');
    expect(canonicalizeTexts([1, null, '前の文言'], map)).toEqual([1, null, '今の文言']);
  });

  it('過去の文言が今の文言と同じ、または2つの項目に重なるときは、どちらに読むか決められないので止める', () => {
    expect(() => buildFormerTextMap([
      { text: '文言A', formerTexts: ['文言B'] },
      { text: '文言B' },
    ], 'テスト')).toThrow('テストの過去の文言が、今の選択肢の文言と同じです: 文言B');
    expect(() => buildFormerTextMap([
      { text: '文言A', formerTexts: ['前の文言'] },
      { text: '文言B', formerTexts: ['前の文言'] },
    ], 'テスト')).toThrow('テストの過去の文言が、2つの項目に重なっています: 前の文言');
  });

  it('過去の文言と今の文言の組を返す', () => {
    const map = buildFormerTextMap([{ text: '今の文言', formerTexts: ['前の文言'] }, { text: 'ほか' }], 'テスト');
    expect(formerTextPairs(map)).toEqual([{ former: '前の文言', current: '今の文言' }]);
  });
});
