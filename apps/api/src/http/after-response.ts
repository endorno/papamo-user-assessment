import type { AppContext } from '../env';

/**
 * 応答を返したあとも task を最後まで続ける（waitUntil）。Googleドライブの操作のように数秒かかり、
 * 応答の中身が結果に左右されないものを、コーチを待たせずに行うために使う。task は失敗を自分で処理しておく。
 * テストなど ExecutionContext の無い呼び出しでは、終わるのを待ってから返す（応答の後で確かめられるように）。
 */
export async function continueAfterResponse(context: AppContext, task: Promise<void>) {
  try {
    context.executionCtx.waitUntil(task);
  } catch {
    await task;
  }
}
