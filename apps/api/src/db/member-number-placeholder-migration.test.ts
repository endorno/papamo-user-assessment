import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { Env } from '../env';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

/** 仮の会員番号を CR00000 にそろえるマイグレーション。ほかのテストと DB を分けるためファイルを分けている。 */
const PLACEHOLDER_MIGRATION = '0010_member_number_placeholder.sql';

const TWENTY_DIGITS = '12345678901234567890';

type ChildSeed = readonly [id: string, shareCode: string, ownerShareCode: string, memberNumber: string, folderId: string | null];

function insertChildren(coachId: string, rows: readonly ChildSeed[], now: string) {
  return testEnv.DB.batch([
    testEnv.DB.prepare(`INSERT INTO coaches (id, email, display_name, created_at, updated_at)
      VALUES (?, ?, 'さとう', ?, ?)`).bind(coachId, `${coachId}@example.com`, now, now),
    ...rows.flatMap(([id, shareCode, ownerShareCode, memberNumber, folderId]) => [
      testEnv.DB.prepare(`INSERT INTO children (
          id, share_code, owner_share_code, created_by, name, member_number, honorific, gender, grade_code, grade_base_year,
          joined_month, ext_unlocked, drive_folder_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'はると', ?, 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?, ?)`)
        .bind(id, shareCode, ownerShareCode, coachId, memberNumber, folderId, now, now),
      testEnv.DB.prepare(`INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, 'owner', ?)`).bind(id, coachId, now),
    ]),
  ]);
}

async function memberNumbersOf(ids: readonly string[]) {
  const children = await testEnv.DB.prepare(`SELECT id, member_number, drive_folder_id, updated_at FROM children
    WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY id`)
    .bind(...ids)
    .all<{ id: string; member_number: string; drive_folder_id: string | null; updated_at: string }>();
  return children.results;
}

async function triggerNames() {
  const triggers = await testEnv.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'children' ORDER BY name`)
    .all<{ name: string }>();
  return triggers.results.map(({ name }) => name);
}

describe('仮の会員番号を CR00000 にそろえる（0010）', () => {
  it('「CR」＋半角数字の番号は桁数を問わずそのまま、以前の仮の番号と英字を含む番号は CR00000 にし、ほかの列・紐づき・トリガーを失わない', async () => {
    const index = testEnv.TEST_MIGRATIONS.findIndex(({ name }) => name === PLACEHOLDER_MIGRATION);
    expect(index).toBeGreaterThan(0);
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS.slice(0, index));

    const now = new Date().toISOString();
    const rows: ChildSeed[] = [
      ['child-01', 'AAAABBBB', 'CCCCDDDD', 'CR12345', 'folder-1'],
      ['child-02', 'EEEEFFFF', 'GGGGHHHH', 'CR00000000', 'folder-2'],
      ['child-03', 'JJJJKKKK', 'LLLLMMMM', 'CR1234', null],
      ['child-04', 'NNNNPPPP', 'QQQQRRRR', 'CR123456', null],
      ['child-05', 'SSSSTTTT', 'UUUUVVVV', 'CR1234567', null],
      ['child-06', 'WWWWXXXX', 'YYYYZZZZ', 'CR123456789', null],
      ['child-07', 'ABCDEFGH', 'JKLMNPQR', `CR${TWENTY_DIGITS}`, null],
      ['child-08', 'STUVWXYZ', 'ABCD2345', 'CR00000', null],
      ['child-09', 'EFGH6789', 'JKLM2345', 'CR1234A', null],
      ['child-10', 'NPQR6789', 'STUV2345', `CR${TWENTY_DIGITS}1`, null],
      ['child-11', 'WXYZ6789', 'ABCD6789', 'AB12345', null],
      ['child-12', 'EFGH2345', 'JKLM6789', 'CR', null],
    ];
    await insertChildren('coach-1', rows, now);

    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    expect(await memberNumbersOf(rows.map(([id]) => id))).toEqual([
      { id: 'child-01', member_number: 'CR12345', drive_folder_id: 'folder-1', updated_at: now },
      // 以前の仮の番号は、新しい仮の番号に。
      { id: 'child-02', member_number: 'CR00000', drive_folder_id: 'folder-2', updated_at: now },
      // 「CR」＋半角数字だけなら、4桁・6桁・7桁・9桁・20桁もそのまま。
      { id: 'child-03', member_number: 'CR1234', drive_folder_id: null, updated_at: now },
      { id: 'child-04', member_number: 'CR123456', drive_folder_id: null, updated_at: now },
      { id: 'child-05', member_number: 'CR1234567', drive_folder_id: null, updated_at: now },
      { id: 'child-06', member_number: 'CR123456789', drive_folder_id: null, updated_at: now },
      { id: 'child-07', member_number: `CR${TWENTY_DIGITS}`, drive_folder_id: null, updated_at: now },
      { id: 'child-08', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      // 英字を含む・上限の20桁を超える・「CR」で始まらない・数字の無い番号は仮の番号に。
      { id: 'child-09', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-10', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-11', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
      { id: 'child-12', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
    ]);
    // 表を作り直していないので、担当の紐づきは残る。
    const links = await testEnv.DB.prepare("SELECT count(*) AS count FROM child_coaches WHERE coach_id = 'coach-1'").first<{ count: number }>();
    expect(links?.count).toBe(rows.length);

    // 列の既定値が新しい仮の番号になり、英大文字と数字だけを守るトリガーも残る。
    await testEnv.DB.prepare(`INSERT INTO children (
        id, share_code, owner_share_code, created_by, name, honorific, gender, grade_code, grade_base_year,
        joined_month, ext_unlocked, created_at, updated_at
      ) VALUES ('child-13', 'NPQR2345', 'STUV6789', 'coach-1', 'はると', 'kun', 'unspecified', 'e1', 2026, '2026-09', 0, ?, ?)`)
      .bind(now, now).run();
    const inserted = await testEnv.DB.prepare("SELECT member_number FROM children WHERE id = 'child-13'").first<{ member_number: string }>();
    expect(inserted?.member_number).toBe('CR00000');
    expect(await triggerNames()).toEqual(['children_member_number_format_insert', 'children_member_number_format_update']);
    await expect(testEnv.DB.prepare("UPDATE children SET member_number = 'CR-1' WHERE id = 'child-13'").run()).rejects.toThrow(/invalid member number/);
  });

  it('同じ内容をもう一度流しても（旧版を当てた staging・ローカルで、名前を変えたこのマイグレーションが流れるとき）、番号・紐づき・記録・トリガーを失わない', async () => {
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
    const placeholderMigration = testEnv.TEST_MIGRATIONS.find(({ name }) => name === PLACEHOLDER_MIGRATION);
    expect(placeholderMigration).toBeDefined();

    // 旧版（「CR」＋5桁以外を仮の番号にする）の後に残りうるのは、「CR」＋5桁と仮の番号だけ。
    const now = new Date().toISOString();
    const rows: ChildSeed[] = [
      ['rerun-1', 'ABCD2222', 'EFGH2222', 'CR54321', 'folder-rerun'],
      ['rerun-2', 'JKLM2222', 'NPQR2222', 'CR00000', null],
    ];
    await insertChildren('coach-rerun', rows, now);
    await testEnv.DB.prepare(`INSERT INTO admin_audit_logs (id, child_id, actor_coach_id, action, target_coach_id, created_at)
      VALUES ('audit-rerun', 'rerun-1', 'coach-rerun', 'create_child', 'coach-rerun', ?)`).bind(now).run();

    // 適用済みの記録に無い名前で流し、名前を変えた 0010 がもう一度流れる状況を作る。
    await applyD1Migrations(testEnv.DB, [{ name: '0010_member_number_placeholder_rerun.sql', queries: placeholderMigration!.queries }]);

    expect(await memberNumbersOf(rows.map(([id]) => id))).toEqual([
      { id: 'rerun-1', member_number: 'CR54321', drive_folder_id: 'folder-rerun', updated_at: now },
      { id: 'rerun-2', member_number: 'CR00000', drive_folder_id: null, updated_at: now },
    ]);
    const links = await testEnv.DB.prepare("SELECT count(*) AS count FROM child_coaches WHERE coach_id = 'coach-rerun'").first<{ count: number }>();
    expect(links?.count).toBe(rows.length);
    const audit = await testEnv.DB.prepare("SELECT count(*) AS count FROM admin_audit_logs WHERE id = 'audit-rerun'").first<{ count: number }>();
    expect(audit?.count).toBe(1);
    expect(await triggerNames()).toEqual(['children_member_number_format_insert', 'children_member_number_format_update']);
    await expect(testEnv.DB.prepare("UPDATE children SET member_number = 'cr1' WHERE id = 'rerun-1'").run()).rejects.toThrow(/invalid member number/);
  });
});
