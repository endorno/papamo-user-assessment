import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { Env } from '../env';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

/** 会員番号の列を足す前（0007 まで）のマイグレーション。 */
const BEFORE_MEMBER_NUMBER = '0008_member_number.sql';

describe('会員番号の追加（0008・0009）', () => {
  it('登録済みのお子さまに仮の会員番号を入れ、Googleドライブのお子さまのフォルダの記録だけを外す', async () => {
    const index = testEnv.TEST_MIGRATIONS.findIndex(({ name }) => name === BEFORE_MEMBER_NUMBER);
    expect(index).toBeGreaterThan(0);
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS.slice(0, index));

    const now = new Date().toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare(`INSERT INTO coaches (id, email, display_name, drive_folder_id, created_at, updated_at)
        VALUES ('coach-1', 'coach@example.com', 'さとう', 'coach-folder', ?, ?)`).bind(now, now),
      ...[['child-1', 'AAAABBBB', 'CCCCDDDD', 'child-folder'], ['child-2', 'EEEEFFFF', 'GGGGHHHH', null]].map(([id, shareCode, ownerShareCode, folderId]) => (
        testEnv.DB.prepare(`INSERT INTO children (
            id, share_code, owner_share_code, created_by, name, honorific, gender, grade_code, grade_base_year,
            joined_month, ext_unlocked, drive_folder_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'coach-1', 'はると', 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?, ?)`)
          .bind(id, shareCode, ownerShareCode, folderId, now, now)
      )),
    ]);

    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    const children = await testEnv.DB.prepare('SELECT id, member_number, drive_folder_id, updated_at FROM children ORDER BY id')
      .all<{ id: string; member_number: string; drive_folder_id: string | null; updated_at: string }>();
    expect(children.results).toEqual([
      { id: 'child-1', member_number: 'CR00000000', drive_folder_id: null, updated_at: now },
      { id: 'child-2', member_number: 'CR00000000', drive_folder_id: null, updated_at: now },
    ]);
    // コーチのフォルダはそのまま使う（名前の決まりを変えていないため）。
    const coach = await testEnv.DB.prepare('SELECT drive_folder_id FROM coaches').first<{ drive_folder_id: string }>();
    expect(coach?.drive_folder_id).toBe('coach-folder');
  });
});
