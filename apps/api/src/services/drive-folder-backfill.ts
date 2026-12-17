import type { DriveFolderBackfillResponse } from '@papamo/shared';
import { and, asc, count, gt, isNull } from 'drizzle-orm';

import { dbFor } from '../db/client';
import { children } from '../db/schema';
import type { Env } from '../env';
import { AssessmentServiceError } from './assessments';
import { driveFailureKind, type DriveConnection } from './google-drive';
import { ensureChildFolder, logDriveFailure } from './report-drive';

/**
 * まだフォルダの無いお子さまに、まとめてフォルダを作る（移行でまとめて登録したお子さまと、登録の裏の作成に失敗した
 * お子さまのため。docs/google-drive.md）。フォルダの記録（children.drive_folder_id）が無いことを「まだ」の印にするので、
 * 何度流しても、作れなかったお子さまだけが対象になる。アーカイブ中のお子さまは作らない（復元した後に開けば作られる）。
 */

function missingFolderCondition(after: string | null) {
  return and(
    isNull(children.driveFolderId),
    isNull(children.archivedAt),
    after ? gt(children.id, after) : undefined,
  );
}

export async function countChildrenWithoutFolder(env: Env, after: string | null = null): Promise<number> {
  const row = await dbFor(env).select({ total: count() }).from(children).where(missingFolderCondition(after)).get();
  return row?.total ?? 0;
}

/**
 * ID の順に `after` より後のお子さまを `limit` 人まで、1人ずつそろえる（ensureChildFolder。フォルダを開くリンクと同じ処理）。
 * Drive の書き込みは1アカウントあたりの速さに上限があるので、並べずに順に送る。
 * 設定の問題（setup）と混雑（busy）では、続けても同じ失敗になるので止める。止めたお子さまは `next` に含めない。
 */
export async function backfillChildFolders(
  env: Env,
  drive: DriveConnection,
  { after, limit }: { after: string | null; limit: number },
): Promise<DriveFolderBackfillResponse> {
  const targets = await dbFor(env)
    .select({ id: children.id })
    .from(children)
    .where(missingFolderCondition(after))
    .orderBy(asc(children.id))
    .limit(limit)
    .all();

  const results: DriveFolderBackfillResponse['results'] = [];
  let next = after;
  let stopped: DriveFolderBackfillResponse['stopped'] = null;
  for (const { id } of targets) {
    try {
      await ensureChildFolder(env, drive, id);
      results.push({ childId: id, ok: true });
    } catch (caught) {
      // 選んでから作るまでの間に削除されたお子さまは、もう作らなくてよい。
      if (!(caught instanceof AssessmentServiceError && caught.code === 'not_found')) {
        logDriveFailure('backfill_child_folder', { childId: id }, caught);
        const reason = driveFailureKind(caught);
        results.push({ childId: id, ok: false, reason });
        if (reason === 'setup' || reason === 'busy') {
          stopped = reason;
          break;
        }
      }
    }
    next = id;
  }

  const remaining = await countChildrenWithoutFolder(env, next);
  console.log(JSON.stringify({
    event: 'drive_folder_backfill',
    processed: results.length,
    failed: results.filter((result) => !result.ok).length,
    stopped,
    remaining,
  }));
  return { results, next, remaining, stopped };
}
