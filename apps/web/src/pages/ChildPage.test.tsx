import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));

import { MASTER_VERSION, RuleBasedReportGenerator, type MeResponse } from '@papamo/shared';

import { ChildPage } from './ChildPage';
import { renderWithProviders, testCoach } from '../test-utils';

const child = {
  id: 'child-1',
  name: 'ゆい',
  honorific: 'chan' as const,
  memberNumber: 'CR12345',
  gender: 'girl' as const,
  gradeCode: 'e1' as const,
  gradeBaseYear: 2025,
  grade: { code: 'e2', name: '小学2年生', ageHint: '7〜8歳', ageGroup: 'sch' as const, graduated: false },
  joinedMonth: '2025-06',
  extUnlocked: false,
  archivedAt: null,
  shareCode: 'ABCD-EFGH',
  ownerShareCode: 'JKLM-NPQR',
  role: 'owner' as const,
  state: { key: 'first' as const, label: '初回アセスメント未実施', order: 1 as const },
  latestAssessment: null,
  createdAt: '2025-06-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  assessments: [],
  latestReport: null,
  driveFolderUrl: null,
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function renderChildPage(tab?: string, me: MeResponse = testCoach) {
  return renderWithProviders(<ChildPage />, { route: `/children/child-1${tab ? `?tab=${tab}` : ''}`, path: '/children/:id', me });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('子どもページ', () => {
  it('現在表示中の学年を基準に登録情報を修正できる', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage('settings');

    const profile = await screen.findByRole('region', { name: '登録情報' });
    expect(profile).toHaveTextContent('2025年6月');
    fireEvent.click(within(profile).getByRole('button', { name: '編集' }));
    expect(within(profile).getByLabelText('現在の学年')).toHaveValue('e2');
    fireEvent.change(within(profile).getByLabelText('お名前（下の名前）'), { target: { value: 'ゆいな' } });
    // 会員番号は「CR」の続きだけを直す。
    expect(within(profile).getByLabelText('会員番号')).toHaveValue('12345');
    fireEvent.change(within(profile).getByLabelText('会員番号'), { target: { value: '87654' } });
    expect(within(profile).getByLabelText('入会月')).toHaveValue('2025');
    fireEvent.change(within(profile).getByLabelText('入会月の月'), { target: { value: '04' } });
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patchCall).toBeDefined();
      const body = JSON.parse(String(patchCall?.[1]?.body));
      expect(body).toMatchObject({ name: 'ゆいな', memberNumber: 'CR87654', joinedMonth: '2025-04' });
      // 学年の欄を変えていないので送らない（進級の基準の年度を変えない）。
      expect(body).not.toHaveProperty('gradeCode');
    });
  });

  it('進級した後に、登録時と同じ学年へ戻す修正も送る', async () => {
    // 2025年度に小学1年生で登録し、いまは小学2年生と表示されている。
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage('settings');

    const profile = await screen.findByRole('region', { name: '登録情報' });
    fireEvent.click(within(profile).getByRole('button', { name: '編集' }));
    fireEvent.change(within(profile).getByLabelText('現在の学年'), { target: { value: 'e1' } });
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({ gradeCode: 'e1' });
    });
  });

  it('高校卒業以上のお子さまは、編集画面でも高校卒業以上を選んだ状態で開き、学年を変えなければ送らない', async () => {
    const graduatedChild = { ...child, gradeCode: 'h3' as const, gradeBaseYear: 2025, grade: { code: 'graduated', name: '高校卒業以上', ageHint: '18歳以上', ageGroup: 'sch' as const, graduated: true } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: graduatedChild })));
    renderChildPage('settings');

    const profile = await screen.findByRole('region', { name: '登録情報' });
    fireEvent.click(within(profile).getByRole('button', { name: '編集' }));
    expect(within(profile).getByLabelText('現在の学年')).toHaveValue('graduated');
    fireEvent.change(within(profile).getByLabelText('お名前（下の名前）'), { target: { value: 'ゆいな' } });
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patchCall?.[1]?.body))).not.toHaveProperty('gradeCode');
    });
  });

  it('学年の選択肢に高校卒業以上があり、選ぶと送る', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage('settings');

    const profile = await screen.findByRole('region', { name: '登録情報' });
    fireEvent.click(within(profile).getByRole('button', { name: '編集' }));
    expect(within(profile).getByRole('option', { name: '高校卒業以上（18歳以上）' })).toBeInTheDocument();
    fireEvent.change(within(profile).getByLabelText('現在の学年'), { target: { value: 'graduated' } });
    fireEvent.click(within(profile).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({ gradeCode: 'graduated' });
    });
  });

  it('会員番号を見出しの横と登録情報に出し、仮の番号には直し方を添える。内部のIDは出さない', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: { ...child, id: '01K7A3B4C5D6E7F8G9HJKM7K3Q', memberNumber: 'CR00000' } })));
    renderChildPage('settings');

    const profile = await screen.findByRole('region', { name: '登録情報' });
    expect(profile).toHaveTextContent('会員番号CR00000');
    expect(profile).toHaveTextContent('仮の番号です');
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('CR00000（仮）');
    expect(document.body).not.toHaveTextContent('7K3Q');
  });

  it('Googleドライブのフォルダは、開く画面を新しいタブで開く（フォルダがまだ無くても開くときに作る）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage(undefined, { ...testCoach, driveEnabled: true });

    const link = await screen.findByRole('link', { name: 'Googleドライブのフォルダ' });
    expect(link).toHaveAttribute('href', `/children/${child.id}/drive`);
    expect(link).toHaveAttribute('target', '_blank');
    // オーナーのフォルダなので、共有を頼む一言は出さない。
    expect(screen.queryByText(/共有を頼んでください/)).not.toBeInTheDocument();
  });

  it('取り込んだだけのコーチにもリンクを出し、開けないときの頼み先を添える', async () => {
    const sharedChild = { ...child, role: 'member' as const, ownerShareCode: undefined };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: sharedChild })));
    renderChildPage(undefined, { ...testCoach, driveEnabled: true });

    expect(await screen.findByRole('link', { name: 'Googleドライブのフォルダ' })).toHaveAttribute('href', `/children/${child.id}/drive`);
    expect(screen.getByText('オーナーのフォルダにあるため、開けないときはオーナーか管理者に共有を頼んでください。')).toBeInTheDocument();
  });

  it('Googleドライブに保存しない環境ではリンクを出さない', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'ゆいちゃん' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Googleドライブのフォルダ' })).not.toBeInTheDocument();
  });

  it('下書きがある場合は新規作成ではなく入力再開へ案内する', async () => {
    const draftChild = {
      ...child,
      state: { key: 'draft' as const, label: 'アセスメント入力中（2/6）', filled: 2, total: 6, order: 0 as const },
      latestAssessment: { id: 'assessment-1', seqNo: 1, status: 'draft' as const, assessedOn: '2026-09-01', unlockExt: false, lv: { post: 3, eyeh: 4 } },
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'draft' as const, assessedOn: '2026-09-01', unlockExt: false, goals: [], updatedAt: '2026-09-01T00:00:00.000Z', completedAt: null, reportAvailable: false, hasUnreportedChanges: false }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: draftChild })));
    renderChildPage();

    const resumeLinks = await screen.findAllByRole('link', { name: '入力を続ける' });
    expect(resumeLinks[0]).toHaveAttribute('href', '/assessments/assessment-1');
    expect(screen.queryByRole('button', { name: 'アセスメントを始める' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '登録・共有' }));
    const management = screen.getByRole('region', { name: '退会・担当解除などの管理' });
    expect(within(management).getByRole('button', { name: '登録を完全に削除' })).toBeInTheDocument();
  });

  it('2回目以降の開始では、前回の修正へ戻る道も示す', async () => {
    const completedChild = {
      ...child,
      state: { key: 'due' as const, label: '次回まであと3日', daysLeft: 3, order: 0.5 as const },
      latestAssessment: { id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, lv: { post: 3, eyeh: 4, hand: 5 } },
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: [], updatedAt: '2026-06-01T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: false }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: completedChild })));
    renderChildPage();

    fireEvent.click(await screen.findByRole('button', { name: 'アセスメントを始める' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('前回：第1回');
    expect(within(dialog).getByRole('button', { name: '新しい回を始める' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '前回の入力を修正する' })).toBeInTheDocument();
  });

  it('前回にレポート未反映の変更があれば、次の回を始める前に前回の入力へ案内する', async () => {
    const pendingChild = {
      ...child,
      state: { key: 'due' as const, label: '次回まであと3日', daysLeft: 3, order: 0.5 as const },
      latestAssessment: { id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, lv: { post: 3, eyeh: 4, hand: 5 } },
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: [], updatedAt: '2026-06-02T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: true }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: pendingChild })));
    renderWithProviders(
      <Routes>
        <Route path="/children/:id" element={<ChildPage />} />
        <Route path="/assessments/:id" element={<p>前回の入力画面です</p>} />
      </Routes>,
      { route: '/children/child-1' },
    );

    expect(await screen.findByText('第1回の入力に、レポートへ反映していない変更があります')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'これまでの歩み' })).toHaveTextContent('レポート未反映');

    fireEvent.click(screen.getByRole('button', { name: 'アセスメントを始める' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('前回の変更がレポートに反映されていません');
    expect(within(dialog).queryByRole('button', { name: '新しい回を始める' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '前回の入力を開く' }));

    expect(await screen.findByText('前回の入力画面です')).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('入会から半年を過ぎて未開放なら、4・5種目目の目安を伝える', async () => {
    const longTermChild = {
      ...child,
      joinedMonth: '2025-01',
      state: { key: 'ok' as const, label: '次回 2026-12-01 予定', dueDate: '2026-12-01', order: 2 as const },
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: [], updatedAt: '2026-06-01T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: false }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: longTermChild })));
    renderChildPage();

    const map = await screen.findByRole('region', { name: '運動の土台となる力' });
    expect(map).toHaveTextContent('4・5種目目を開放できる時期です');
    expect(screen.queryByRole('checkbox', { name: /4・5種目目を今回から開放/ })).not.toBeInTheDocument();
  });

  it('最初のレポート作成後は完全削除を表示しない', async () => {
    const completedChild = {
      ...child,
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: [], updatedAt: '2026-06-01T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: false }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: completedChild })));
    renderChildPage('settings');

    const management = await screen.findByRole('region', { name: '退会・担当解除などの管理' });
    expect(within(management).queryByRole('button', { name: '登録を完全に削除' })).not.toBeInTheDocument();
  });

  it('削除の確認で、Googleドライブのフォルダもゴミ箱へ移ることを伝える', async () => {
    const withFolder = { ...child, driveFolderUrl: 'https://drive.google.com/drive/folders/child-folder' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: withFolder })));
    renderChildPage('settings');

    const management = await screen.findByRole('region', { name: '退会・担当解除などの管理' });
    fireEvent.click(within(management).getByRole('button', { name: '登録を完全に削除' }));
    const dialog = await screen.findByRole('dialog', { name: 'この登録を完全に削除しますか？' });
    expect(dialog).toHaveTextContent('Googleドライブのこのお子さまのフォルダもゴミ箱へ移します');
  });

  it('Googleドライブのフォルダが無いお子さまの削除では、フォルダに触れない', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage('settings');

    const management = await screen.findByRole('region', { name: '退会・担当解除などの管理' });
    fireEvent.click(within(management).getByRole('button', { name: '登録を完全に削除' }));
    const dialog = await screen.findByRole('dialog', { name: 'この登録を完全に削除しますか？' });
    expect(dialog).not.toHaveTextContent('Googleドライブ');
  });

  it('オーナーには担当を外れる手順を示す', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child })));
    renderChildPage('settings');

    const management = await screen.findByRole('region', { name: '退会・担当解除などの管理' });
    expect(management).toHaveTextContent('オーナーを移すコード');
    expect(within(management).queryByRole('button', { name: '自分の担当一覧から外す' })).not.toBeInTheDocument();
  });

  it('目標は子ども詳細から編集できず、最新の完了回を表示する', async () => {
    const completedChild = {
      ...child,
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: ['転びにくくなってほしい'], updatedAt: '2026-06-01T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: false }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: completedChild })));
    renderChildPage();

    const goals = await screen.findByRole('region', { name: '今期の目標' });
    expect(goals).toHaveTextContent('転びにくくなってほしい');
    expect(within(goals).queryByRole('button', { name: '編集' })).not.toBeInTheDocument();
    expect(within(goals).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('コーチ向けのメニューはレポート先頭へ案内し、振り返りと計画のタブは置かない', async () => {
    const latestReport = await new RuleBasedReportGenerator().generate({
      child: { name: 'ゆい', honorific: 'chan', grade: '小学2年生', gradeCode: 'e2', ageHint: '7〜8歳', ageGroup: 'sch', joinedMonth: '2025-06' },
      coach: { displayName: 'さとうコーチ' },
      assessment: {
        seqNo: 1,
        assessedOn: '2026-06-01',
        unlockExt: false,
        data: {
          lv: { post: 8, eyeh: 0, hand: 4 },
          observations: { post: [], eyeh: ['指示理解の難しさ'], hand: [] },
          observationNotes: { hand: '左右の切り替えで止まる。' },
          engagement: { dur: 2, sup: 1 },
          troubles: ['姿勢がすぐ崩れる／机に伏せる・寝転がる'],
          copm: [],
        },
      },
      master: { version: MASTER_VERSION },
      generatedAt: '2026-06-01T00:00:00.000Z',
    });
    const completedChild = {
      ...child,
      assessments: [{ id: 'assessment-1', seqNo: 1, status: 'done' as const, assessedOn: '2026-06-01', unlockExt: false, goals: [], updatedAt: '2026-06-01T00:00:00.000Z', completedAt: '2026-06-01T00:00:00.000Z', reportAvailable: true, hasUnreportedChanges: false }],
      latestReport,
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ child: completedChild })));
    // 以前の「振り返りと計画」タブのURLで開いても、概要を出す。
    renderChildPage('plan');

    const nextLesson = await screen.findByRole('region', { name: '次のレッスンに向けて' });
    expect(within(nextLesson).getByRole('link', { name: 'メニューを見る' })).toHaveAttribute('href', '/reports/assessment-1#coach-menu');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['概要', '登録・共有']);
    expect(screen.getByRole('tab', { name: '概要' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('link', { name: '最新のレポート' })).toHaveAttribute('href', '/reports/assessment-1');
  });

  it('共有先で削除済みの子どもを開いた場合は担当一覧へ戻す', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      error: { code: 'not_found', message: 'お子さまが見つかりません。' },
    }, 404)));
    renderWithProviders(
      <Routes>
        <Route path="/children/:id" element={<ChildPage />} />
        <Route path="/" element={<p>担当一覧へ戻りました</p>} />
      </Routes>,
      { route: '/children/child-1' },
    );

    expect(await screen.findByText('担当一覧へ戻りました')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('削除されたため');
  });
});
