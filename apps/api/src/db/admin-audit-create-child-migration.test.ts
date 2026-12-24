import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { Env } from '../env';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

/** 操作の記録に create_child を足す前（0010 まで）のマイグレーション。ほかのテストと DB を分けるためファイルを分けている。 */
const CREATE_CHILD_MIGRATION = '0011_admin_audit_create_child.sql';

describe('操作の記録に「代理で登録」（0011）・アーカイブと復元（0013）・登録情報の修正（0014）を足す', () => {
  it('それまでの記録を残したまま 足した操作を受け付け、ほかの値は受け付けない', async () => {
    const index = testEnv.TEST_MIGRATIONS.findIndex(({ name }) => name === CREATE_CHILD_MIGRATION);
    expect(index).toBeGreaterThan(0);
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS.slice(0, index));

    const now = new Date().toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare(`INSERT INTO coaches (id, email, display_name, created_at, updated_at)
        VALUES ('admin-1', 'admin@example.com', '事務局', ?, ?), ('coach-1', 'coach@example.com', 'さとう', ?, ?)`)
        .bind(now, now, now, now),
      testEnv.DB.prepare(`INSERT INTO children (
          id, share_code, owner_share_code, created_by, name, member_number, honorific, gender, grade_code, grade_base_year,
          joined_month, ext_unlocked, created_at, updated_at
        ) VALUES ('child-1', 'AAAABBBB', 'CCCCDDDD', 'coach-1', 'はると', 'CR12345', 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?)`)
        .bind(now, now),
      testEnv.DB.prepare(`INSERT INTO admin_audit_logs (id, child_id, actor_coach_id, action, target_coach_id, previous_owner_id, created_at)
        VALUES ('log-1', 'child-1', 'admin-1', 'transfer_owner', 'coach-1', 'admin-1', ?)`).bind(now),
    ]);

    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    const logs = await testEnv.DB.prepare('SELECT id, action, previous_owner_id FROM admin_audit_logs').all();
    expect(logs.results).toEqual([{ id: 'log-1', action: 'transfer_owner', previous_owner_id: 'admin-1' }]);

    const insertLog = (id: string, action: string) => testEnv.DB.prepare(`INSERT INTO admin_audit_logs
        (id, child_id, actor_coach_id, action, target_coach_id, previous_owner_id, created_at)
        VALUES (?, 'child-1', 'admin-1', ?, 'coach-1', NULL, ?)`).bind(id, action, now).run();
    await insertLog('log-2', 'create_child');
    await insertLog('log-4', 'archive_child');
    await insertLog('log-5', 'unarchive_child');
    await insertLog('log-6', 'update_child');
    await expect(insertLog('log-3', 'unknown')).rejects.toThrow();

    // お子さまを削除したら記録も消える（外部キーとインデックスを失っていない）。
    await testEnv.DB.prepare(`DELETE FROM children WHERE id = 'child-1'`).run();
    const remaining = await testEnv.DB.prepare('SELECT count(*) AS count FROM admin_audit_logs').first<{ count: number }>();
    expect(remaining?.count).toBe(0);
    const indexes = await testEnv.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'admin_audit_logs_child_id'`).all();
    expect(indexes.results).toHaveLength(1);
  });
});
