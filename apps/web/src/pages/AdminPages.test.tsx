import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));

import type { AdminChild, AdminChildDetail, AdminChildrenResponse, AdminCoach, AdminCoachSummary } from '@papamo/shared';

import { AppHeader } from '../components/AppHeader';
import { pageItems } from '../components/Pagination';
import { AdminChildPage } from './AdminChildPage';
import { AdminChildrenPage } from './AdminChildrenPage';
import { AdminCoachesPage } from './AdminCoachesPage';
import { renderWithProviders, testCoach } from '../test-utils';

const admin = { ...testCoach, id: 'admin-1', displayName: 'じむきょく', isAdmin: true };
const recently = new Date().toISOString();

const coaches: AdminCoach[] = [
  { id: 'admin-1', displayName: 'じむきょく', email: 'office@example.com', lastSeenAt: recently, createdAt: recently },
  { id: 'coach-a', displayName: 'さとう', email: 'sato@example.com', lastSeenAt: recently, createdAt: recently },
  { id: 'coach-b', displayName: 'たなか', email: 'tanaka@example.com', lastSeenAt: '2026-01-05T00:00:00.000Z', createdAt: recently },
  { id: 'coach-c', displayName: null, email: 'new@example.com', lastSeenAt: recently, createdAt: recently },
];

const CHILD_COUNTS: Record<string, [number, number]> = {
  'admin-1': [0, 0],
  'coach-a': [2, 1],
  'coach-b': [1, 1],
  'coach-c': [0, 0],
};

const directory: AdminCoachSummary[] = coaches.map((coach) => ({
  ...coach,
  activeChildren: CHILD_COUNTS[coach.id]![0],
  ownedChildren: CHILD_COUNTS[coach.id]![1],
}));

const grade = { code: 'e1', name: '小学1年生', ageHint: '6〜7歳', ageGroup: 'sch' as const, graduated: false };

function adminChild(overrides: Partial<AdminChild> & Pick<AdminChild, 'id' | 'name'>): AdminChild {
  return {
    honorific: 'kun',
    memberNumber: 'CR12345',
    gradeCode: 'e1',
    grade,
    joinedMonth: '2026-04',
    archivedAt: null,
    createdAt: '2026-04-01T00:00:00.000Z',
    shareCode: 'AAAA-BBBB',
    ownerShareCode: 'CCCC-DDDD',
    coaches: [{ coachId: 'coach-a', role: 'owner', linkedAt: '2026-04-01T00:00:00.000Z' }],
    state: { key: 'first', label: '初回アセスメント未実施', order: 1 },
    latestCompleted: null,
    draft: null,
    ...overrides,
  };
}

const children: AdminChild[] = [
  adminChild({ id: '01K7A3B4C5D6E7F8G9HJKM7K3Q', name: 'はると', draft: { id: 'assessment-1', seqNo: 1 } }),
  adminChild({
    id: '01K7A3B4C5D6E7F8G9HJKMZZ22',
    name: 'ゆい',
    honorific: 'chan',
    shareCode: 'WXYZ-2345',
    coaches: [
      { coachId: 'coach-b', role: 'owner', linkedAt: '2026-04-01T00:00:00.000Z' },
      { coachId: 'coach-a', role: 'member', linkedAt: '2026-05-01T00:00:00.000Z' },
    ],
    state: { key: 'ok', label: '次回 2027-01-10 予定', dueDate: '2027-01-10', order: 2 },
    latestCompleted: { id: 'assessment-9', seqNo: 2, assessedOn: '2026-10-10', coachId: 'coach-b' },
  }),
];

function listResponse(list: AdminChild[], overrides: Partial<AdminChildrenResponse> = {}): AdminChildrenResponse {
  return {
    children: list,
    coaches,
    page: 1,
    pageSize: 50,
    total: list.length,
    counts: { active: 2, archived: 1, states: { first: 1, due: 0, ok: 1 } },
    ...overrides,
  };
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** URL ごとに応答を返す fetch。思っていない通信はテストを落とす。 */
function routeFetch(route: (url: string, init?: RequestInit) => Response | undefined) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const routed = route(url, init);
    if (!routed) throw new Error(`想定していない通信: ${url}`);
    return routed;
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** 一覧の通信の URL（/api/admin/children?...）。 */
function listUrls(mock: ReturnType<typeof routeFetch>) {
  return mock.mock.calls.map(([input]) => String(input)).filter((url) => url.startsWith('/api/admin/children'));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function rowNames() {
  return within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0]!.textContent ?? '');
}

describe('管理画面：すべてのお子さま', () => {
  it('対応が必要な順の1ページ目を出し、状態ごとの人数で絞り込める', async () => {
    const fetchMock = routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url.startsWith('/api/admin/children')) return response(listResponse(url.includes('state=ok') ? [children[1]!] : children));
      return undefined;
    });
    renderWithProviders(<AdminChildrenPage />, { route: '/admin', me: admin });

    await screen.findByRole('table');
    expect(rowNames()).toEqual([expect.stringContaining('はると'), expect.stringContaining('ゆい')]);
    expect(screen.getByText('2名中 1〜2名')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ゆいちゃん' })).toHaveAttribute('href', '/admin/children/01K7A3B4C5D6E7F8G9HJKMZZ22');
    // オーナーのたなかコーチは60日以上使っていないので、行にも印を付ける。
    expect(screen.getByRole('link', { name: 'ゆいちゃん' }).closest('tr')).toHaveTextContent('たなかコーチ60日以上利用なし');
    expect(listUrls(fetchMock)).toEqual(['/api/admin/children']);
    expect(screen.getByRole('link', { name: '＋ ほかのコーチのお子さまを登録' })).toHaveAttribute('href', '/admin/children/new');

    // 入力中でも状態は完了した回で決め、入力中の回は「最後のアセスメント」の欄に添える。
    const drafting = screen.getByRole('link', { name: 'はるとくん' }).closest('tr')!;
    expect(drafting).toHaveTextContent('初回アセスメント未実施');
    expect(drafting).toHaveTextContent('第1回を入力中');

    const states = screen.getByRole('group', { name: '状態で絞り込む' });
    expect(within(states).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['すべて2', '初回未実施1', '次回が近い・過ぎている0', '予定どおり1']);
    fireEvent.click(within(states).getByRole('button', { name: /予定どおり/ }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?state=ok'));
    await waitFor(() => expect(rowNames()).toEqual([expect.stringContaining('ゆい')]));
    expect(within(states).getByRole('button', { name: /予定どおり/ })).toHaveAttribute('aria-pressed', 'true');

    // アーカイブ中には状態が無いので、在籍を切り替えると状態の絞り込みを外して隠す。
    fireEvent.change(screen.getByLabelText('在籍'), { target: { value: 'archived' } });
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?scope=archived&state=ok'));
    expect(screen.queryByRole('group', { name: '状態で絞り込む' })).not.toBeInTheDocument();
  });

  it('打ち終わってから探し、条件を変えると1ページ目に戻す', async () => {
    const fetchMock = routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url.startsWith('/api/admin/children')) {
        const page = Number(new URL(url, 'https://example.com').searchParams.get('page') ?? '1');
        return response(listResponse(children, { total: 120, page }));
      }
      return undefined;
    });
    renderWithProviders(<AdminChildrenPage />, { route: '/admin', me: admin });

    const pages = await screen.findByRole('navigation', { name: 'お子さまの一覧のページ' });
    expect(screen.getByText('120名中 1〜50名')).toBeInTheDocument();
    expect(within(pages).getByRole('button', { name: '1ページ目' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(pages).getByRole('button', { name: '次へ' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?page=2'));
    expect(await screen.findByText('120名中 51〜100名')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('探す'), { target: { value: 'wxyz' } });
    fireEvent.change(screen.getByLabelText('探す'), { target: { value: 'wxyz2345 ' } });
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?q=wxyz2345'));
    // 打っている途中の文字では問い合わせない。
    expect(listUrls(fetchMock)).not.toContain('/api/admin/children?q=wxyz');
    expect(screen.getByLabelText('探す')).toHaveValue('wxyz2345 ');

    fireEvent.click(screen.getByRole('button', { name: '条件をすべて外す' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children'));
    expect(screen.getByLabelText('探す')).toHaveValue('');
  });

  it('コーチを名前で探して絞り込み、そのコーチの担当の人数とオーナーだけの絞り込みを出す', async () => {
    const fetchMock = routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url.startsWith('/api/admin/children')) return response(listResponse(url.includes('coach=') ? [children[1]!] : children));
      return undefined;
    });
    renderWithProviders(<AdminChildrenPage />, { route: '/admin', me: admin });
    await screen.findByRole('table');

    const picker = screen.getByRole('combobox', { name: 'コーチ' });
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: 'new@' } });
    // 表示名が無く担当もいないコーチは候補に出さない。
    expect(screen.getByText('当てはまるコーチがいません。')).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'たなか' } });
    fireEvent.click(screen.getByRole('option', { name: /たなかコーチ/ }));

    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?coach=coach-b'));
    expect(screen.getByText('たなかコーチの担当')).toBeInTheDocument();
    expect(screen.getByText('在籍中の担当 1名（うちオーナー 1名）・')).toBeInTheDocument();
    await waitFor(() => expect(rowNames()).toEqual([expect.stringContaining('ゆい')]));
    // 選んだコーチは、お子さまの欄のバッジではなく担当の欄の名前で強調する。
    expect(rowNames()[0]).not.toContain('オーナー');
    expect(within(screen.getByRole('table')).getByText('たなかコーチ').tagName).toBe('MARK');
    expect(within(screen.getByRole('table')).getByText('さとうコーチ').tagName).not.toBe('MARK');

    fireEvent.click(screen.getByRole('checkbox', { name: 'オーナーのお子さまだけ' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children?coach=coach-b&role=owner'));

    fireEvent.click(screen.getByRole('button', { name: 'たなかコーチの選択を外す' }));
    await waitFor(() => expect(listUrls(fetchMock).at(-1)).toBe('/api/admin/children'));
    expect(screen.getByRole('combobox', { name: 'コーチ' })).toHaveFocus();
  });

  it('選んだコーチがメンバーなら、「ほかN名」に隠さず先頭に出して強調する', async () => {
    const linkedAt = '2026-05-01T00:00:00.000Z';
    const child = adminChild({
      id: '01K7A3B4C5D6E7F8G9HJKMZZ33',
      name: 'そうた',
      coaches: [
        { coachId: 'coach-b', role: 'owner', linkedAt },
        { coachId: 'admin-1', role: 'member', linkedAt },
        { coachId: 'coach-c', role: 'member', linkedAt },
        { coachId: 'coach-a', role: 'member', linkedAt },
      ],
    });
    routeFetch((url) => (url === '/api/admin/coaches' ? response({ coaches: directory }) : response(listResponse([child]))));
    renderWithProviders(<AdminChildrenPage />, { route: '/admin?coach=coach-a', me: admin });

    const cells = within(await screen.findByRole('table')).getAllByRole('cell');
    expect(cells[2]).toHaveTextContent('さとうコーチ、じむきょくコーチ、ほか1名');
    expect(within(cells[2]!).getByText('さとうコーチ').tagName).toBe('MARK');
    expect(cells[1]!.querySelector('mark')).toBeNull();
  });

  it('ヘッダーの「管理」は管理者にだけ出す', () => {
    renderWithProviders(<AppHeader breadcrumbs={[{ label: '担当の子ども' }]} />, { me: admin });
    expect(screen.getByRole('link', { name: '管理' })).toHaveAttribute('href', '/admin');
    cleanup();
    renderWithProviders(<AppHeader breadcrumbs={[{ label: '担当の子ども' }]} />);
    expect(screen.queryByRole('link', { name: '管理' })).not.toBeInTheDocument();
  });

  it('ページ番号は前後と両端だけを出し、間を「…」でつなぐ', () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(pageItems(1, 20)).toEqual([1, 2, 'gap', 20]);
    expect(pageItems(3, 20)).toEqual([1, 2, 3, 4, 'gap', 20]);
    expect(pageItems(6, 20)).toEqual([1, 'gap', 5, 6, 7, 'gap', 20]);
    expect(pageItems(20, 200)).toEqual([1, 'gap', 19, 20, 21, 'gap', 200]);
  });
});

describe('管理画面：コーチ', () => {
  const many: AdminCoachSummary[] = [
    ...directory,
    ...Array.from({ length: 60 }, (_, index) => ({
      id: `extra-${index}`,
      displayName: `ほか${String(index).padStart(2, '0')}`,
      email: `extra${index}@example.com`,
      lastSeenAt: recently,
      createdAt: recently,
      activeChildren: 0,
      ownedChildren: 0,
    })),
  ];

  it('連絡がつかないかもしれないオーナーを知らせ、絞り込み・ページ分けして担当のお子さまへ案内する', async () => {
    routeFetch((url) => (url === '/api/admin/coaches' ? response({ coaches: many }) : undefined));
    renderWithProviders(<AdminCoachesPage />, { route: '/admin/coaches', path: '/admin/coaches', me: admin });

    expect(await screen.findByText('64名中 1〜50名')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'コーチ' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'コーチの一覧のページ' })).getByRole('button', { name: '次へ' }));
    expect(await screen.findByText('64名中 51〜64名')).toBeInTheDocument();

    const notice = screen.getByText(/1名が在籍中のお子さまのオーナーです/).parentElement!;
    fireEvent.click(within(notice).getByRole('button', { name: '該当するコーチを表示' }));
    expect(await screen.findByText('1名中 1〜1名')).toBeInTheDocument();
    expect(rowNames()).toEqual([expect.stringContaining('たなかコーチ')]);
    expect(screen.getByRole('link', { name: /担当のお子さま\s?（たなかコーチ）/ })).toHaveAttribute('href', '/admin?coach=coach-b');

    fireEvent.change(screen.getByLabelText('表示'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('探す'), { target: { value: 'SATO@' } });
    expect(rowNames()).toEqual([expect.stringContaining('さとうコーチ')]);
    fireEvent.change(screen.getByLabelText('探す'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('表示'), { target: { value: 'unregistered' } });
    expect(rowNames()).toEqual([expect.stringContaining('new@example.com')]);
  });
});

const detail: AdminChildDetail = {
  ...children[1]!,
  gender: 'girl',
  extUnlocked: false,
  createdBy: 'coach-b',
  driveFolderUrl: null,
  assessments: [
    { id: 'assessment-9', seqNo: 2, status: 'done', assessedOn: '2026-10-10', coachId: 'coach-b', completedAt: recently, reportAvailable: true, hasUnreportedChanges: false },
  ],
  auditLogs: [
    { id: 'log-1', action: 'transfer_owner', actorCoachId: 'admin-1', targetCoachId: 'coach-b', previousOwnerId: 'coach-a', createdAt: '2026-11-01T03:00:00.000Z' },
    { id: 'log-0', action: 'create_child', actorCoachId: 'admin-1', targetCoachId: 'coach-a', previousOwnerId: null, createdAt: '2026-10-01T03:00:00.000Z' },
  ],
};

describe('管理画面：お子さまの詳細', () => {
  function renderDetail() {
    return renderWithProviders(<AdminChildPage />, { route: `/admin/children/${detail.id}`, path: '/admin/children/:id', me: admin });
  }

  // 詳細の応答には関わったコーチだけが載る（担当にする候補はコーチの一覧から引く）。
  const related = coaches.filter((coach) => coach.id === 'coach-a' || coach.id === 'coach-b' || coach.id === 'admin-1');

  it('共有コード・担当・履歴・操作の記録を見せ、レポートは閲覧の導線だけを置く', async () => {
    routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url === `/api/admin/children/${detail.id}`) return response({ child: detail, coaches: related });
      return undefined;
    });
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'ゆいちゃん' })).toBeInTheDocument();
    const share = screen.getByRole('region', { name: '共有コード' });
    expect(share).toHaveTextContent('WXYZ-2345');
    expect(share).toHaveTextContent('CCCC-DDDD');
    expect(screen.getByRole('region', { name: '担当しているコーチ' })).toHaveTextContent('60日以上このツールを使っていません');
    expect(within(screen.getByRole('region', { name: 'アセスメントの履歴' })).getByRole('link', { name: 'レポート' }))
      .toHaveAttribute('href', '/reports/assessment-9');
    expect(screen.getByRole('region', { name: '管理者による操作の記録' }))
      .toHaveTextContent('たなかコーチをオーナーにしました（元のオーナー：さとうコーチ）');
    expect(screen.getByRole('region', { name: '管理者による操作の記録' })).toHaveTextContent('さとうコーチをオーナーにして登録しました');
    // 担当していない管理者には子どもページを出さず、自分を担当に追加する導線を出す。
    expect(screen.queryByRole('link', { name: '子どもページを開く' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '自分を担当に追加' })).toBeInTheDocument();
    // 表示名を登録していないコーチと、すでに担当しているコーチは選べない。
    const picker = screen.getByRole('combobox', { name: 'ほかのコーチを担当にする' });
    fireEvent.focus(picker);
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(screen.getByRole('option')).toHaveTextContent('じむきょくコーチ');
    fireEvent.change(picker, { target: { value: 'new@' } });
    expect(screen.getByText('当てはまるコーチがいません。')).toBeInTheDocument();
  });

  it.each([
    ['管理者の代理登録・一括登録なら「管理者」', detail.auditLogs, '管理者'],
    ['コーチ本人の登録ならコーチ名', detail.auditLogs.filter((log) => log.action !== 'create_child'), 'たなかコーチ'],
  ])('登録した人に、%sを出す', async (_label, auditLogs, expected) => {
    routeFetch((url) => (url === '/api/admin/coaches'
      ? response({ coaches: directory })
      : response({ child: { ...detail, auditLogs }, coaches: related })));
    renderDetail();

    const profile = await screen.findByRole('region', { name: '登録情報' });
    expect(within(profile).getByText('登録した人').nextElementSibling).toHaveTextContent(new RegExp(`^${expected}$`));
  });

  it('コーチを探して選び、確認してから担当に追加する', async () => {
    const added: AdminChildDetail = {
      ...detail,
      coaches: [...detail.coaches, { coachId: 'admin-1', role: 'member', linkedAt: recently }],
    };
    const fetchMock = routeFetch((url, init) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url === `/api/admin/children/${detail.id}`) return response({ child: detail, coaches: related });
      if (url === `/api/admin/children/${detail.id}/members` && init?.method === 'POST') return response({ child: added, coaches: related });
      return undefined;
    });
    renderDetail();

    const picker = await screen.findByRole('combobox', { name: 'ほかのコーチを担当にする' });
    const addButton = screen.getByRole('button', { name: '担当（メンバー）に追加' });
    expect(addButton).toBeDisabled();
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: 'じむ' } });
    fireEvent.keyDown(picker, { key: 'Enter' });
    expect(screen.getByRole('group', { name: 'ほかのコーチを担当にする' })).toHaveTextContent('じむきょくコーチ');

    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('自分をゆいちゃんの担当に追加しますか？');
    fireEvent.click(within(dialog).getByRole('button', { name: '担当に追加する' }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith('/members')
      && (init as RequestInit | undefined)?.body === JSON.stringify({ coachId: 'admin-1' }))).toBe(true));
    expect(await screen.findByRole('link', { name: '子どもページを開く' })).toHaveAttribute('href', `/children/${detail.id}`);
  });

  it('確認してからオーナーを移し、結果を描き直す', async () => {
    const transferred: AdminChildDetail = {
      ...detail,
      coaches: [
        { coachId: 'coach-a', role: 'owner', linkedAt: '2026-05-01T00:00:00.000Z' },
        { coachId: 'coach-b', role: 'member', linkedAt: '2026-04-01T00:00:00.000Z' },
      ],
    };
    const fetchMock = routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url === `/api/admin/children/${detail.id}`) return response({ child: detail, coaches: related });
      if (url === `/api/admin/children/${detail.id}/owner`) return response({ child: transferred, coaches: related });
      return undefined;
    });
    renderDetail();

    const coachesPanel = await screen.findByRole('region', { name: '担当しているコーチ' });
    const satoRow = within(coachesPanel).getByText('さとうコーチ').closest('tr')!;
    fireEvent.click(within(satoRow).getByRole('button', { name: 'オーナーにする' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('いまのオーナー（たなかコーチ）は担当メンバーになります');
    fireEvent.click(within(dialog).getByRole('button', { name: 'オーナーにする' }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === `/api/admin/children/${detail.id}/owner`);
      expect(call?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ coachId: 'coach-a' }) });
    });
    await waitFor(() => {
      const row = within(coachesPanel).getByText('さとうコーチ').closest('tr')!;
      expect(row).toHaveTextContent('オーナー');
      expect(within(row).queryByRole('button', { name: 'オーナーにする' })).not.toBeInTheDocument();
    });
  });

  it('確認してからアーカイブし、復元できる表示に変える。レポートがあれば削除は出さない', async () => {
    const archived: AdminChildDetail = { ...detail, archivedAt: recently, state: null };
    const fetchMock = routeFetch((url) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url === `/api/admin/children/${detail.id}`) return response({ child: detail, coaches: related });
      if (url === `/api/admin/children/${detail.id}/archive`) return response({ child: archived, coaches: related });
      return undefined;
    });
    renderDetail();

    const panel = await screen.findByRole('region', { name: 'アーカイブ・削除' });
    expect(within(panel).queryByRole('button', { name: '登録を完全に削除' })).not.toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: '退会としてアーカイブ' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('会員番号：CR12345');
    fireEvent.click(within(dialog).getByRole('button', { name: 'アーカイブする' }));

    expect(await within(panel).findByRole('button', { name: 'アーカイブから復元' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.find(([url]) => String(url).endsWith('/archive'))?.[1]).toMatchObject({ method: 'POST' });
  });

  it('レポートの前なら、どの登録かと消えるものを確かめてから削除する。失敗したらダイアログに理由を出す', async () => {
    const unreported: AdminChildDetail = {
      ...detail,
      driveFolderUrl: 'https://drive.google.com/drive/folders/x',
      assessments: [{ ...detail.assessments[0]!, seqNo: 1, status: 'draft', completedAt: null, reportAvailable: false }],
    };
    let failing = true;
    const fetchMock = routeFetch((url, init) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (init?.method === 'DELETE') {
        return failing ? response({ error: { code: 'internal', message: '削除を中止しました。' } }, 500) : new Response(null, { status: 204 });
      }
      if (url === `/api/admin/children/${detail.id}`) return response({ child: unreported, coaches: related });
      return undefined;
    });
    renderDetail();

    fireEvent.click(await screen.findByRole('button', { name: '登録を完全に削除' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('会員番号：CR12345');
    expect(dialog).toHaveTextContent('オーナー：たなかコーチ');
    expect(dialog).toHaveTextContent('入力中の第1回アセスメントも消えます');
    expect(dialog).toHaveTextContent('フォルダもゴミ箱へ移します');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: '完全に削除する' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('削除を中止しました。');

    failing = false;
    fireEvent.click(within(dialog).getByRole('button', { name: '完全に削除する' }));
    expect(await screen.findByText('ゆいちゃん（CR12345）の登録を削除しました。')).toBeInTheDocument();
  });

  it('登録情報を直して保存する。失敗したら入力を残して理由を出す', async () => {
    const updated: AdminChildDetail = { ...detail, name: 'ゆいな', memberNumber: 'CR99999' };
    let failing = true;
    const fetchMock = routeFetch((url, init) => {
      if (url === '/api/admin/coaches') return response({ coaches: directory });
      if (url !== `/api/admin/children/${detail.id}`) return undefined;
      if (init?.method !== 'PATCH') return response({ child: detail, coaches: related });
      return failing ? response({ error: { code: 'internal', message: '保存できませんでした。' } }, 500) : response({ child: updated, coaches: related });
    });
    renderDetail();

    const profile = await screen.findByRole('region', { name: '登録情報' });
    fireEvent.click(within(profile).getByRole('button', { name: '編集' }));
    expect(within(profile).getByLabelText('現在の学年')).toHaveValue('e1');
    fireEvent.change(within(profile).getByLabelText('お名前（下の名前）'), { target: { value: 'ゆいな' } });
    fireEvent.change(within(profile).getByLabelText('会員番号'), { target: { value: '99999' } });
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));
    expect(await within(profile).findByRole('alert')).toHaveTextContent('保存できませんでした。');
    expect(within(profile).getByLabelText('お名前（下の名前）')).toHaveValue('ゆいな');

    failing = false;
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('heading', { name: 'ゆいなちゃん' })).toBeInTheDocument();
    expect(within(profile).getByRole('button', { name: '編集' })).toBeInTheDocument();
    const call = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH').at(-1);
    // 学年は変えていないので送らない（送ると今年度の基準で置き直してしまうため）。
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ name: 'ゆいな', memberNumber: 'CR99999', honorific: 'chan', gender: 'girl', joinedMonth: '2026-04' });
  });

  it('アーカイブ中は登録情報の編集を出さない', async () => {
    routeFetch((url) => (url === '/api/admin/coaches'
      ? response({ coaches: directory })
      : response({ child: { ...detail, archivedAt: recently, state: null }, coaches: related })));
    renderDetail();
    const profile = await screen.findByRole('region', { name: '登録情報' });
    expect(within(profile).queryByRole('button', { name: '編集' })).not.toBeInTheDocument();
  });
});
