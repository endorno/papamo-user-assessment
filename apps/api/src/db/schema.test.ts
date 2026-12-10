import { applyD1Migrations, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Env } from '../env';
import { createAssessment } from '../services/assessments';
import { createChild } from '../services/children';
import { upsertCoach } from '../services/coaches';

const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

describe('D1データ制約', () => {
  it('外部キー・役割・単一オーナーをDBで保証する', async () => {
    const owner = await upsertCoach(testEnv, {
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@example.com`,
    });
    const anotherCoach = await upsertCoach(testEnv, {
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@example.com`,
    });
    const child = await createChild(testEnv, owner.id, {
      name: '制約確認',
      honorific: 'san',
      gender: 'unspecified',
      gradeCode: 'e1',
      joinedMonth: '2026-09',
      memberNumber: 'CR12345678',
    });
    const now = new Date().toISOString();

    await expect(testEnv.DB.prepare(
      'INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, ?, ?)',
    ).bind(child.id, crypto.randomUUID(), 'member', now).run()).rejects.toThrow(/FOREIGN KEY/);

    await expect(testEnv.DB.prepare(
      'INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, ?, ?)',
    ).bind(child.id, anotherCoach.id, 'invalid', now).run()).rejects.toThrow(/CHECK constraint/);

    await expect(testEnv.DB.prepare(
      'INSERT INTO child_coaches (child_id, coach_id, role, created_at) VALUES (?, ?, ?, ?)',
    ).bind(child.id, anotherCoach.id, 'owner', now).run()).rejects.toThrow(/UNIQUE constraint/);

    await expect(testEnv.DB.prepare(
      'UPDATE children SET gender = ? WHERE id = ?',
    ).bind('unknown', child.id).run()).rejects.toThrow(/CHECK constraint/);

    await expect(testEnv.DB.prepare(
      'UPDATE children SET honorific = ? WHERE id = ?',
    ).bind('none', child.id).run()).rejects.toThrow(/CHECK constraint/);

    for (const joinedMonth of ['2026-09-01', '2026-13', '2026-00']) {
      await expect(testEnv.DB.prepare(
        'UPDATE children SET joined_month = ? WHERE id = ?',
      ).bind(joinedMonth, child.id).run()).rejects.toThrow(/CHECK constraint/);
    }

    // 会員番号は英大文字と数字だけ（列の CHECK は Drizzle で書けないため、トリガーで守る）。
    for (const memberNumber of ['', 'cr123', 'CR-123', 'ＣＲ１２３', 'CR 123', `CR${'1'.repeat(31)}`]) {
      await expect(testEnv.DB.prepare(
        'UPDATE children SET member_number = ? WHERE id = ?',
      ).bind(memberNumber, child.id).run()).rejects.toThrow(/invalid member number/);
    }
  });

  it('会員番号を入れずに作った行（列を足す前のお子さま）には仮の番号が入り、兄弟の重複も入れられる', async () => {
    const coach = await upsertCoach(testEnv, {
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@example.com`,
    });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    await testEnv.DB.prepare(`
      INSERT INTO children (
        id, share_code, owner_share_code, created_by, name, honorific, gender, grade_code, grade_base_year,
        joined_month, ext_unlocked, created_at, updated_at
      ) VALUES (?, 'AAAABBBB', 'CCCCDDDD', ?, '既存', 'chan', 'unspecified', 'k2', 2026, '2026-09', 0, ?, ?)
    `).bind(id, coach.id, now, now).run();
    const stored = await testEnv.DB.prepare('SELECT member_number FROM children WHERE id = ?').bind(id).first<{ member_number: string }>();
    expect(stored?.member_number).toBe('CR00000000');

    const input = { honorific: 'chan' as const, gender: 'unspecified' as const, gradeCode: 'k2' as const, joinedMonth: '2026-09', memberNumber: 'CR55550000' };
    const sister = await createChild(testEnv, coach.id, { ...input, name: 'あね' });
    const brother = await createChild(testEnv, coach.id, { ...input, name: 'おとうと' });
    expect([sister.memberNumber, brother.memberNumber]).toEqual(['CR55550000', 'CR55550000']);
  });

  it('子どもごとの下書き1件をDBで保証する', async () => {
    const coach = await upsertCoach(testEnv, {
      id: crypto.randomUUID(),
      email: `${crypto.randomUUID()}@example.com`,
    });
    const child = await createChild(testEnv, coach.id, {
      name: '下書き制約',
      honorific: 'chan',
      gender: 'unspecified',
      gradeCode: 'k2',
      joinedMonth: '2026-09',
      memberNumber: 'CR12345678',
    });
    const assessment = await createAssessment(testEnv, child.id, coach.id, false);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await expect(testEnv.DB.prepare(`
      INSERT INTO assessments (
        id, child_id, seq_no, status, assessed_on, coach_id, unlock_ext,
        prev_assessment_id, master_version, data, revision, mutation_id,
        created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, 'draft', '2026-09-12', ?, 0, NULL, 'test', '{}', 1, ?, ?, ?, NULL)
    `).bind(id, child.id, 2, coach.id, id, now, now).run()).rejects.toThrow(/UNIQUE constraint/);

    await expect(testEnv.DB.prepare(`
      INSERT INTO reports (
        id, assessment_id, assessment_revision, generator, content, created_at, updated_at
      ) VALUES (?, ?, 1, 'rule_v1', '{}', ?, ?)
    `).bind(crypto.randomUUID(), assessment.id, now, now).run()).rejects.toThrow(/revision mismatch/);
  });
});
