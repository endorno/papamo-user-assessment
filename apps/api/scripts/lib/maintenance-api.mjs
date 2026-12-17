// 保守用API（/api/maintenance/*）を手元のスクリプトから呼ぶための共通部分。
// 対象の環境・保守用のトークン・送り直し・実行前の確認をここにまとめる（docs/google-drive.md・docs/bulk-import.md）。
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';

export const BASE_URLS = {
  local: 'http://localhost:8787',
  staging: 'https://user-assessment-staging.heyasupo-lab.com',
  production: 'https://user-assessment.heyasupo-lab.com',
};

// 通信の失敗・サーバーの 5xx は、待ってから送り直す（保守用API はどれも、同じリクエストを送り直してよい作りにしている）。
const RETRY_WAIT_MS = 10_000;
const MAX_RETRIES = 3;

/** 続けても同じ結果になるので止める。メッセージはそのまま画面に出す。 */
export class StopError extends Error {}

export function baseUrlOf(target) {
  const baseUrl = BASE_URLS[target];
  if (!baseUrl) throw new StopError('対象は local / staging / production のどれかを指定してください。');
  return baseUrl;
}

export function maintenanceToken() {
  const token = process.env.MAINTENANCE_TOKEN;
  if (!token) {
    throw new StopError('環境変数 MAINTENANCE_TOKEN に、その環境の Secret と同じ値を入れてください（docs/google-drive.md・docs/bulk-import.md）。');
  }
  return token;
}

/**
 * 保守用API の1つの経路を呼ぶ関数を返す。応答は JSON で返す。
 * トークン違い・API が閉じている・入力の誤りは、やり直しても同じなので止める。
 */
export function maintenanceEndpoint(target, path, { notFoundHint = '' } = {}) {
  const endpoint = `${baseUrlOf(target)}/api/maintenance${path}`;
  const token = maintenanceToken();
  return async function call(init) {
    for (let attempt = 1; ; attempt += 1) {
      let response;
      try {
        response = await fetch(endpoint, {
          ...init,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        });
      } catch (caught) {
        if (attempt > MAX_RETRIES) throw new StopError(`${endpoint} に接続できませんでした（${caught.message}）。`);
        console.warn(`接続できませんでした。${RETRY_WAIT_MS / 1000}秒待って送り直します（${attempt}/${MAX_RETRIES}）。`);
        await sleep(RETRY_WAIT_MS);
        continue;
      }

      const body = await response.json().catch(() => null);
      if (response.ok) return body;
      const message = body?.error?.message ?? `HTTP ${response.status}`;
      if (response.status === 401) throw new StopError(`トークンが違います。${target} の MAINTENANCE_TOKEN と同じ値か確かめてください。`);
      if (response.status === 404) {
        throw new StopError(`${message}（${target} に MAINTENANCE_TOKEN の Secret が入っているか${notFoundHint}確かめてください）`);
      }
      if (response.status < 500 || attempt > MAX_RETRIES) throw new StopError(message);
      console.warn(`サーバーが失敗を返しました（${message}）。${RETRY_WAIT_MS / 1000}秒待って送り直します（${attempt}/${MAX_RETRIES}）。`);
      await sleep(RETRY_WAIT_MS);
    }
  };
}

/** 書き込む前の確認。--yes で省ける。確認できない（端末でない）ときは中止する。 */
export async function confirm(question, { yes }) {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    console.error('確認できないため中止しました。続けるときは --yes を付けてください。');
    return false;
  }
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await readline.question(`${question} [y/N] `);
  readline.close();
  return answer.trim().toLowerCase() === 'y';
}

/** main の戻り値を終了コードにする。StopError はメッセージだけを出して止める。 */
export async function runScript(main) {
  try {
    process.exit(await main());
  } catch (caught) {
    if (!(caught instanceof StopError)) throw caught;
    console.error(caught.message);
    process.exit(1);
  }
}

export { sleep };
