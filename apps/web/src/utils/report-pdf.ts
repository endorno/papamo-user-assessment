import type { ReportAudience } from '@papamo/shared';

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 読めるスタイルシートは中身を、読めない別オリジンのもの（Google Fonts）は URL のまま引き継ぐ。 */
function collectStyles(ownerDocument: Document) {
  const rules: string[] = [];
  const links: string[] = [];
  for (const sheet of Array.from(ownerDocument.styleSheets)) {
    try {
      rules.push(Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n'));
    } catch {
      if (sheet.href) links.push(sheet.href);
    }
  }
  return { rules, links };
}

// 保護者向けはコーチ用の紙面（data-coach-only）を外した本体、コーチ向けは先頭のコーチ用の紙面と本体。
// Googleドライブへはコーチ向けだけを送り、保護者向けはサーバーが同じ紙面からコーチ用の紙面を除いたページを書き出す。
const REMOVED_ELEMENTS: Record<ReportAudience, string> = {
  parent: '[data-print-hidden], [data-coach-only], script',
  coach: '[data-print-hidden], script',
};

function readAsDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('画像を読み取れませんでした。'));
    reader.readAsDataURL(blob);
  });
}

/** 画像をHTMLに埋め込む。PDFを作るサーバーのブラウザは、このサイトの画像を読みに行けないため。 */
async function embedImage(image: HTMLImageElement) {
  const source = image.getAttribute('src');
  if (!source || source.startsWith('data:')) return;
  const response = await fetch(source);
  const blob = await response.blob();
  // 無いファイルには SPA の index.html が 200 で返るため、種類も確かめる（図の抜けたPDFを保存しない）。
  if (!response.ok || !blob.type.startsWith('image/')) throw new Error('レポートの図を読み込めませんでした。');
  image.setAttribute('src', await readAsDataUrl(blob));
}

/**
 * 画面に表示しているレポートを、サーバーでそのままPDFにできる1枚のHTMLにまとめる。
 * CSS Modules のクラスは祖先要素のクラスに依存するため、シートだけでなくレポート全体を複製する。
 * 複製とCSSの読み取りは最初の await より前に済ませる（待つ間にほかの画面へ移っても、呼んだときの紙面を使うため）。
 */
export async function buildReportHtml(root: HTMLElement, title: string, audience: ReportAudience) {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(REMOVED_ELEMENTS[audience]).forEach((element) => element.remove());
  const { rules, links } = collectStyles(root.ownerDocument);
  await Promise.all(Array.from(clone.querySelectorAll('img'), embedImage));
  const linkTags = links.map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`).join('');
  // CSS の文字列に </style> が含まれていても、style 要素が途中で閉じないようにする。
  const css = rules.join('\n').replace(/<\/style/gi, '<\\/style');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${linkTags}<style>${css}</style></head><body>${clone.outerHTML}</body></html>`;
}

// 解放が早すぎるとダウンロードが始まる前に URL が消えるブラウザがあるため、しばらく残す。
const OBJECT_URL_LIFETIME_MS = 60_000;

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
}
