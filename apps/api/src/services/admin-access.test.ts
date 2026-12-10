import { describe, expect, it } from 'vitest';

import { adminAllowlistOf, isAdminCoach, isListedAdmin } from './admin-access';

const coach = { id: 'coach-1', email: 'Coach@Example.com' };

describe('管理者の判定（lesson-admin と同じ規則）', () => {
  it('両方とも空なら誰も管理者にしない', () => {
    expect(isAdminCoach({}, coach)).toBe(false);
    expect(isAdminCoach({ ADMIN_USER_EMAILS: ' , ', ADMIN_USER_IDS: '' }, coach)).toBe(false);
  });

  it('メールは大文字・小文字と前後の空白を問わずに当てる', () => {
    expect(isAdminCoach({ ADMIN_USER_EMAILS: 'other@example.com,  coach@example.COM ' }, coach)).toBe(true);
    expect(isAdminCoach({ ADMIN_USER_EMAILS: 'other@example.com' }, coach)).toBe(false);
  });

  it('ID とメールはどちらかに当たれば管理者', () => {
    expect(isAdminCoach({ ADMIN_USER_IDS: 'coach-1', ADMIN_USER_EMAILS: 'other@example.com' }, coach)).toBe(true);
    expect(isAdminCoach({ ADMIN_USER_IDS: 'coach-2' }, coach)).toBe(false);
  });

  it('メールの無いユーザーは ID でだけ当てる', () => {
    const allowlist = adminAllowlistOf({ ADMIN_USER_EMAILS: 'coach@example.com', ADMIN_USER_IDS: 'coach-9' });
    expect(isListedAdmin(allowlist, { id: 'coach-1', email: null })).toBe(false);
    expect(isListedAdmin(allowlist, { id: 'coach-9' })).toBe(true);
  });
});
