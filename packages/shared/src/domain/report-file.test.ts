import { describe, expect, it } from 'vitest';

import { reportFileTitle } from './report-file';

describe('レポートPDFのファイル名', () => {
  const report = { memberNumber: 'CR12345678', childName: 'はると', honorific: 'kun' as const, seqNo: 3 };

  it('保護者向けは会員番号を先頭に、名前・敬称・回で作る', () => {
    expect(reportFileTitle(report, 'parent')).toBe('CR12345678_のびしろ発見レポート_はるとくん_第3回');
  });

  it('コーチ向けは保護者向けと取り違えないよう末尾に「コーチ用」を付ける', () => {
    expect(reportFileTitle(report, 'coach')).toBe('CR12345678_のびしろ発見レポート_はるとくん_第3回_コーチ用');
  });
});
