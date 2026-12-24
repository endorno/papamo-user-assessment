import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { Env } from '../env';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

describe('D1初期マイグレーション', () => {
  it('最終スキーマとレポート整合性トリガーを空のDBへ構築する', async () => {
    expect(testEnv.TEST_MIGRATIONS.map(({ name }) => name)).toEqual([
      '0000_initial_schema.sql',
      '0001_report_consistency_triggers.sql',
      '0002_report_assessment_input.sql',
      '0003_google_drive.sql',
      '0004_remove_env_supports.sql',
      '0005_remove_ppi_memo.sql',
      '0006_remove_wants.sql',
      '0007_admin_audit_logs.sql',
      '0008_member_number.sql',
      '0009_member_number_rules.sql',
      '0010_member_number_placeholder.sql',
      '0011_admin_audit_create_child.sql',
      '0012_coach_email_unique.sql',
      '0013_admin_audit_archive.sql',
      '0014_admin_audit_update_child.sql',
    ]);

    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

    const childColumns = await testEnv.DB.prepare('PRAGMA table_info(children)').all<{ name: string }>();
    expect(childColumns.results.map(({ name }) => name)).toContain('gender');
    expect(childColumns.results.map(({ name }) => name)).not.toContain('goals');
    expect(childColumns.results.map(({ name }) => name)).toContain('joined_month');
    expect(childColumns.results.map(({ name }) => name)).not.toContain('joined_on');
    expect(childColumns.results.map(({ name }) => name)).toContain('member_number');

    const reportColumns = await testEnv.DB.prepare('PRAGMA table_info(reports)').all<{ name: string }>();
    expect(reportColumns.results.map(({ name }) => name)).toContain('assessment_input');
    expect(reportColumns.results.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'drive_parent_file_id',
      'drive_coach_file_id',
      'drive_saved_at',
      'drive_report_updated_at',
    ]));
    expect(childColumns.results.map(({ name }) => name)).toContain('drive_folder_id');
    const coachColumns = await testEnv.DB.prepare('PRAGMA table_info(coaches)').all<{ name: string }>();
    expect(coachColumns.results.map(({ name }) => name)).toEqual(expect.arrayContaining(['drive_folder_id', 'drive_shared_email']));
    // 同じメールアドレスのコーチは、大文字・小文字が違っても2人にできない（AGENTS.md §2.1）。
    const now = new Date().toISOString();
    const insertCoach = testEnv.DB.prepare('INSERT INTO coaches (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)');
    await insertCoach.bind(crypto.randomUUID(), 'same@example.com', now, now).run();
    await expect(insertCoach.bind(crypto.randomUUID(), 'Same@Example.com', now, now).run()).rejects.toThrow('coaches_email_unique');

    const auditColumns = await testEnv.DB.prepare('PRAGMA table_info(admin_audit_logs)').all<{ name: string }>();
    expect(auditColumns.results.map(({ name }) => name)).toEqual([
      'id',
      'child_id',
      'actor_coach_id',
      'action',
      'target_coach_id',
      'previous_owner_id',
      'created_at',
    ]);

    const triggers = await testEnv.DB.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
      ORDER BY name
    `).all<{ name: string }>();
    expect(triggers.results.map(({ name }) => name)).toEqual([
      'children_member_number_format_insert',
      'children_member_number_format_update',
      'reports_assessment_consistency_insert',
      'reports_assessment_consistency_update',
    ]);
  });
});
