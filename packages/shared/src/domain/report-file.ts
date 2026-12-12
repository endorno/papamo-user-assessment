import { REPORT_TITLE } from '../master/report-copy';
import type { Honorific } from '../schema/assessment';

const HONORIFIC_LABELS: Record<Honorific, string> = {
  kun: 'くん',
  chan: 'ちゃん',
  san: 'さん',
};

export function honorificLabel(honorific: Honorific) {
  return HONORIFIC_LABELS[honorific] ?? '';
}

/** 保護者向けはコーチ用の紙面を外した本体の2枚、コーチ向けは先頭のコーチ用2枚と本体2枚の4枚。 */
export type ReportAudience = 'parent' | 'coach';

/**
 * レポートPDFのファイル名（拡張子なし）。ダウンロードとGoogleドライブで同じ名前にする。
 * 他の台帳と突き合わせやすいよう会員番号を先頭に置き、同じお名前のお子さまのPDFもこれで見分ける。
 */
export function reportFileTitle(
  report: { memberNumber: string; childName: string; honorific: Honorific; seqNo: number },
  audience: ReportAudience,
) {
  const title = `${report.memberNumber}_${REPORT_TITLE}_${report.childName}${honorificLabel(report.honorific)}_第${report.seqNo}回`;
  return audience === 'coach' ? `${title}_コーチ用` : title;
}
