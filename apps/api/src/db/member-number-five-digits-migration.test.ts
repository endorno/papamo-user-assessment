import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { Env } from '../env';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

/** 会員番号を「CR」＋5桁にそろえる前（0009 まで）のマイグレーション。ほかのテストと DB を分けるためファイルを分けている。 */
const BEFORE_FIVE_DIGITS = '0010_member_number_five_digits.sql';

describe('会員番号を「CR」＋5桁にそろえる（0010）', () => {
  it('5桁の番号はそのまま、それ以外は仮の CR00000 にし、ほかの列・紐づき・トリガーを失わない', async () => {
    const index = testEnv.TEST_MIGRATIONS.findIndex(({ name }) => name === BEFORE_FIVE_DIGITS);
    expect(index).toBeGreaterThan(0);
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS.slice(0, index));

    const now = new Date().toISOString();
    const rows = [
      ['child-1', 'AAAABBBB', 'CCCCDDDD', 'CR12345', 'folder-1'],
      ['child-2', 'EEEEFFFF', 'GGGGHHHH', 'CR00000000', 'folder-2'],
      ['child-3', 'JJJJKKKK', 'LLLLMMMM', 'CR12345678', null],
      ['child-4', 'NNNNPPPP', 'QQQQRRRR', 'CR1234', null],
      ['child-5', 'SSSSTTTT', 'UUUUVVVV', 'CR1234A', null],
      ['child-6', 'WWWWXXXX', 'YYYYZZZZ', 'CR00000', null],
    ] as const;
    await testEnv.DB.batch([
      testEnv.DB.prepare(`INSERT INTO coaches (id, email, display_name, created_at, updated_at)
        VALUES ('coach-1', 'coach@example.com', 'さとう', ?, ?)`).bind(now, now),
      ...rows.flatMap(([id, shareCode, ownerShareCode, memberNumber, folderId]) => [
        testEnv.DB.prepare(`INSERT INTO children (
            id, share_code, owner_share_code, created_by, name, member_number, honorific, gender, grade_code, grade_base_year,
            joined_month, ext_unlocked, drive_folder_id, created_at, updated_at
          ) VALUES (?, ?, ?, 'coach-1', 'はると', ?, 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?, ?)`)
          .bind(id, shareCode, ownerShareCode, memberNumber, folderId, now, now),
        testEnv.DB.prepare(`INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, 'coach-1', 'owner', ?)`).bind(id, now),
      ]),
    ]);

    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    const children = await testEnv.DB.prepare('SELECT id, member_number, drive_folder_id, updated_at FROM children ORDER BY id')
      .all<{ id: string; member_number: string; drive_folder_id: string | null; updated_at: string }>();
    expect(children.results).toEqual([
      { id: 'child-1', member_number: 'CR12345', drive_folder_id: 'folder-1', updated_at: now },
      { id: 'child-2', member_number: 'CR00000', drive_folder_id: 'folder-2', updated_at: now },
      { id: 'child-3', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-4', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-5', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-6', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
    ]);
    // 表を作り直していないので、担当の紐づきは残る。
    const links = await testEnv.DB.prepare('SELECT count(*) AS count FROM child_coaches').first<{ count: number }>();
    expect(links?.count).toBe(rows.length);

    // 列の既定値が新しい仮の番号になり、英大文字と数字だけを守るトリガーも残る。
    await testEnv.DB.prepare(`INSERT INTO children (
        id, share_code, owner_share_code, created_by, name, honorific, gender, grade_code, grade_base_year,
        joined_month, ext_unlocked, created_at, updated_at
      ) VALUES ('child-7', 'ABCDEFGH', 'JKLMNPQR', 'coach-1', 'はると', 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?)`)
      .bind(now, now).run();
    const inserted = await testEnv.DB.prepare("SELECT member_number FROM children WHERE id = 'child-7'").first<{ member_number: string }>();
    expect(inserted?.member_number).toBe('CR00000');
    await expect(testEnv.DB.prepare("UPDATE children SET member_number = 'CR-1' WHERE id = 'child-7'").run()).rejects.toThrow(/invalid member number/);
  });
});
