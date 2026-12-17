import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));

import { AdminNewChildPage } from './AdminNewChildPage';
import { renderWithProviders, testCoach } from '../test-utils';

const admin = { ...testCoach, id: 'admin-1', displayName: 'じむきょく', isAdmin: true };
const recently = new Date().toISOString();
const coaches = [
  { id: 'admin-1', displayName: 'じむきょく', email: 'office@example.com', lastSeenAt: recently, createdAt: recently, activeChildren: 0, ownedChildren: 0 },
  { id: 'coach-a', displayName: 'たなか', email: 'tanaka@example.com', lastSeenAt: recently, createdAt: recently, activeChildren: 3, ownedChildren: 2 },
  { id: 'coach-c', displayName: null, email: 'new@example.com', lastSeenAt: recently, createdAt: recently, activeChildren: 0, ownedChildren: 0 },
];
const detail = {
  id: 'child-1',
  name: 'ゆい',
  honorific: 'chan',
  memberNumber: 'CR12345',
  gradeCode: 'e1',
  grade: { code: 'e1', name: '小学1年生', ageHint: '6〜7歳', ageGroup: 'sch', graduated: false },
  joinedMonth: '2026-12',
  archivedAt: null,
  createdAt: recently,
  shareCode: 'AAAA-BBBB',
  ownerShareCode: 'CCCC-DDDD',
  coaches: [{ coachId: 'coach-a', role: 'owner', linkedAt: recently }],
  state: { key: 'first', label: '初回アセスメント未実施', order: 1 },
  latestCompleted: null,
  draft: null,
  gender: 'unspecified',
  extUnlocked: false,
  createdBy: 'coach-a',
  driveFolderUrl: null,
  assessments: [],
  auditLogs: [],
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/children/new" element={<AdminNewChildPage />} />
      <Route path="/admin" element={<p>管理画面の一覧です</p>} />
      <Route path="/admin/children/:id" element={<p>管理画面のお子さまの詳細です</p>} />
    </Routes>,
    { route: '/admin/children/new', me: admin },
  );
}

function fillChild() {
  fireEvent.change(screen.getByLabelText('お名前（下の名前）'), { target: { value: 'ゆい' } });
  fireEvent.change(screen.getByLabelText('現在の学年'), { target: { value: 'e1' } });
}

describe('管理画面：ほかのコーチのお子さまを登録', () => {
  it('オーナーを選ぶまで登録できない。表示名を登録していないコーチは選べない', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ coaches })));
    renderPage();

    fillChild();
    expect(screen.getByRole('button', { name: 'この内容で登録する' })).toBeDisabled();

    fireEvent.focus(screen.getByRole('combobox', { name: 'オーナー（担当コーチ）' }));
    const list = await screen.findByRole('listbox');
    // 管理者自身も選べる。
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(2));
    fireEvent.click(within(list).getByRole('option', { name: /たなか/ }));
    expect(screen.getByRole('button', { name: 'この内容で登録する' })).toBeEnabled();
  });

  it('選んだコーチをオーナーにして登録し、管理画面のお子さまの詳細へ移る', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input).endsWith('/api/admin/coaches')) return response({ coaches });
      return response({ child: detail, coaches: [coaches[1]] }, 201);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();

    fillChild();
    fireEvent.focus(screen.getByRole('combobox', { name: 'オーナー（担当コーチ）' }));
    const list = await screen.findByRole('listbox');
    fireEvent.click(await within(list).findByRole('option', { name: /たなか/ }));
    fireEvent.click(screen.getByRole('button', { name: 'この内容で登録する' }));

    expect(await screen.findByText('管理画面のお子さまの詳細です')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('ゆいちゃんをたなかコーチのお子さまとして登録しました');
    const createCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/api/admin/children'));
    expect(createCall?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      name: 'ゆい',
      honorific: 'chan',
      gender: 'unspecified',
      gradeCode: 'e1',
      joinedMonth: expect.stringMatching(/^\d{4}-\d{2}$/),
      memberNumber: 'CR00000',
      ownerCoachId: 'coach-a',
    });
  });
});
