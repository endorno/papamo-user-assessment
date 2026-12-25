import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildReportHtml } from './report-pdf';

describe('buildReportHtml', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('レポート全体と読めるCSSを1枚のHTMLにまとめ、紙面に要らない要素とスクリプトを外す', async () => {
    const style = document.createElement('style');
    style.textContent = '.sheet { color: red; }';
    document.head.append(style);
    document.body.innerHTML = `
      <main class="report">
        <div data-print-hidden><button>PDFをダウンロード</button></div>
        <section class="sheet">1枚目</section>
        <script>alert(1)</script>
      </main>`;

    const html = await buildReportHtml(document.querySelector('main')!, 'のびしろ発見レポート_<はると>くん', 'parent');

    expect(html).toMatch(/^<!doctype html><html lang="ja">/);
    expect(html).toContain('<title>のびしろ発見レポート_&lt;はると&gt;くん</title>');
    expect(html).toMatch(/<style>[^<]*\.sheet \{\s*color: red;\s*\}/);
    expect(html).toContain('<main class="report">');
    expect(html).toContain('<section class="sheet">1枚目</section>');
    expect(html).not.toContain('PDFをダウンロード');
    expect(html).not.toContain('<script');
  });

  it('保護者向けにはコーチ向けの紙面を入れず、コーチ向けには末尾まで入れる', async () => {
    document.body.innerHTML = `
      <main class="report">
        <section class="sheet">4枚目</section>
        <div data-print-hidden>ここからはコーチ向け</div>
        <section class="sheet" data-coach-only>メニュー提案</section>
      </main>`;
    const root = document.querySelector('main')!;

    const parentHtml = await buildReportHtml(root, 'のびしろ発見レポート', 'parent');
    expect(parentHtml).toContain('4枚目');
    expect(parentHtml).not.toContain('メニュー提案');

    const coachHtml = await buildReportHtml(root, 'のびしろ発見レポート_コーチ用', 'coach');
    expect(coachHtml).toContain('4枚目');
    expect(coachHtml).toContain('メニュー提案');
    // 画面だけの切れ目は、どちらのPDFにも入れない。
    expect(coachHtml).not.toContain('ここからはコーチ向け');
    // 画面の表示はそのまま残す。
    expect(root).toHaveTextContent('メニュー提案');
  });

  it('画像はHTMLに埋め込み、画面の画像は変えない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['<svg/>'], { type: 'image/svg+xml' }) })));
    document.body.innerHTML = '<main><section class="sheet"><img src="/assets/map.svg" alt="図"></section></main>';

    const html = await buildReportHtml(document.querySelector('main')!, 'のびしろ発見レポート', 'parent');

    expect(html).toContain(`src="data:image/svg+xml;base64,${btoa('<svg/>')}"`);
    expect(document.querySelector('img')).toHaveAttribute('src', '/assets/map.svg');
  });

  it('画像の代わりに画面のHTMLが返ったら、図の抜けたPDFを作らずに失敗にする', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['<!doctype html>'], { type: 'text/html' }) })));
    document.body.innerHTML = '<main><img src="/assets/old.svg" alt="図"></main>';

    await expect(buildReportHtml(document.querySelector('main')!, 'のびしろ発見レポート', 'parent')).rejects.toThrow('レポートの図を読み込めませんでした。');
  });
});
