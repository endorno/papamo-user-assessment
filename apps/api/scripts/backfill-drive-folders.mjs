// まだフォルダの無いお子さまに、Googleドライブのフォルダをまとめて作る（移行でまとめて登録したとき・抜け漏れを直すとき）。
// サーバーの保守用API（/api/maintenance/drive-folders）を、一巡するまで少しずつ呼ぶ。手順は docs/google-drive.md。
//
//   read -rs MAINTENANCE_TOKEN && export MAINTENANCE_TOKEN
//   pnpm --filter @papamo/api drive:backfill <local|staging|production>
//
// 何度流しても、フォルダの無いお子さまだけが対象になる。途中で止めても、作れなかったお子さまがいても、
// 同じコマンドをもう一度流せば残りの分だけを作る。出力はお子さまの ID だけ（名前は出さない）。
import { baseUrlOf, confirm, maintenanceEndpoint, runScript, sleep, StopError } from './lib/maintenance-api.mjs';

// 1回のリクエストで扱う人数（API の上限は25）。1回が十秒ほどで返り、進み具合が見える大きさにする。
const BATCH_SIZE = 10;
// Drive が混み合っていたら待ってから同じ位置で続ける。続けて混み合う回数がこれを超えたら止める。
const BUSY_WAIT_MS = 60_000;
const MAX_BUSY_WAITS = 5;

const target = process.argv[2];

async function main() {
  const baseUrl = baseUrlOf(target);
  const call = maintenanceEndpoint(target, '/drive-folders', { notFoundHint: '、Drive が設定されているか' });
  const { missing } = await call({ method: 'GET' });
  if (missing === 0) {
    console.log(`${target}：フォルダの無いお子さまはいません。`);
    return 0;
  }
  const question = `${target}（${baseUrl}）で ${missing}名分のフォルダを作ります。続けますか？`;
  if (!(await confirm(question, { yes: process.argv.includes('--yes') }))) return 1;

  const failed = [];
  let created = 0;
  let after = null;
  let busyWaits = 0;
  for (;;) {
    const result = await call({ method: 'POST', body: JSON.stringify({ after, limit: BATCH_SIZE }) });
    created += result.results.filter((item) => item.ok).length;
    failed.push(...result.results.filter((item) => !item.ok && item.reason === 'unknown').map((item) => item.childId));
    console.log(`作成 ${created}名 / 失敗 ${failed.length}名 / 残り ${result.remaining}名`);

    if (result.stopped === 'setup') {
      throw new StopError('Drive の設定の問題で止めました（サービスアカウントの鍵・共有ドライブの権限など）。docs/google-drive.md の「うまく保存できないとき」を確かめてから、同じコマンドで続きを流してください。');
    }
    if (result.stopped === 'busy') {
      busyWaits += 1;
      if (busyWaits > MAX_BUSY_WAITS) throw new StopError('Drive が混み合っているため止めました。しばらく待ってから同じコマンドで続きを流してください。');
      console.warn(`Drive が混み合っています。${BUSY_WAIT_MS / 1000}秒待って続けます（${busyWaits}/${MAX_BUSY_WAITS}）。`);
      await sleep(BUSY_WAIT_MS);
    } else {
      busyWaits = 0;
    }

    after = result.next;
    if (result.remaining === 0) break;
  }

  if (failed.length > 0) {
    console.error(`作れなかったお子さま（${failed.length}名）：\n${failed.join('\n')}`);
    console.error('同じコマンドをもう一度流すと、この分だけをやり直します。続けて失敗するときは、Cloudflare のログの google_drive_failed（backfill_child_folder）を確かめてください。');
    return 1;
  }
  console.log(`${target}：${created}名分のフォルダを作りました。`);
  return 0;
}

await runScript(main);
