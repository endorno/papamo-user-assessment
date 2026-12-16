/**
 * アプリの外（Googleドライブなど）へ移る。履歴に残さないので、戻るでこの画面に戻って開き直すことがない。
 * jsdom は画面の移動を扱えないため、テストで差し替えられるよう1か所にまとめる。
 */
export function replaceWithExternalPage(url: string) {
  window.location.replace(url);
}
