import type { children } from '../db/schema';
import type { Env } from '../env';
import { childHasReport, deleteChildBeforeFirstReport } from './children';
import { driveFailureKind, type DriveConnection } from './google-drive';
import { logDriveFailure, trashChildFolder } from './report-drive';

type DeletionResult =
  | { ok: true }
  | { ok: false; code: 'conflict'; message: string; status: 409 }
  | { ok: false; code: 'internal'; message: string; status: 500 };

const REPORTED: DeletionResult = {
  ok: false,
  code: 'conflict',
  message: '最初のレポートを作成したお子さまは削除できません。',
  status: 409,
};

/**
 * 最初のレポートの前のお子さまを、Googleドライブのフォルダごと削除する。オーナーの削除と管理者の削除で共通。
 * 操作してよい人かどうかは、呼び出し側で確かめる。
 */
export async function deleteChildWithFolder(
  env: Env,
  drive: DriveConnection | null,
  child: Pick<typeof children.$inferSelect, 'id' | 'driveFolderId'>,
): Promise<DeletionResult> {
  if (await childHasReport(env, child.id)) return REPORTED;
  // 登録時に作ったGoogleドライブのフォルダも、先にゴミ箱へ移す。削除した後では記録が無くなり、だれも片付けられない
  // 空のフォルダが残るため、移せなかったら削除を止めて、もう一度押してもらう。
  if (drive && child.driveFolderId) {
    try {
      await trashChildFolder(drive, child.driveFolderId);
    } catch (caught) {
      logDriveFailure('trash_child_folder', { childId: child.id, folderId: child.driveFolderId }, caught);
      const next = driveFailureKind(caught) === 'setup'
        ? '管理者に共有ドライブの設定を確認してもらってください。'
        : '少し待ってからもう一度お試しください。';
      return {
        ok: false,
        code: 'internal',
        message: `Googleドライブのフォルダをゴミ箱へ移せなかったため、削除を中止しました。${next}`,
        status: 500,
      };
    }
  }
  // 確かめてから削除するまでの間にレポートが作られた場合も、ここで止まる（ゴミ箱へ移したフォルダは、次に開いたときに作り直す）。
  return (await deleteChildBeforeFirstReport(env, child.id)) ? { ok: true } : REPORTED;
}
