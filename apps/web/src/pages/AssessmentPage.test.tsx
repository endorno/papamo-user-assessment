import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));

import {
  assessmentPatchRequestSchema,
  emptyCopmGoal,
  SURVEY_TROUBLE_COLUMNS,
  SURVEY_WANT_COLUMNS,
  type AssessmentData,
} from '@papamo/shared';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { AssessmentPage } from './AssessmentPage';
import { MeProvider } from '../app/MeContext';
import { UnsavedChangesProvider } from '../app/UnsavedChangesContext';
import { ToastProvider } from '../components/Toast';
import { renderWithProviders, testCoach } from '../test-utils';

const assessment = {
  id: 'assessment-1',
  childId: 'child-1',
  seqNo: 1,
  status: 'draft' as const,
  assessedOn: '2026-09-12',
  coachId: 'coach-1',
  unlockExt: false,
  prevAssessmentId: null,
  masterVersion: '2026-09.3',
  data: {
    lv: {},
    observations: {},
    observationNotes: {},
    engagement: {},
    troubles: [],
    copm: [],
  },
  createdAt: '2026-09-12T00:00:00.000Z',
  updatedAt: '2026-09-12T00:00:00.000Z',
  completedAt: null,
  readOnly: false,
  reported: null,
  previous: null,
  child: {
    id: 'child-1',
    name: 'ゆい',
    honorific: 'chan' as const,
    memberNumber: 'CR12345678',
    archivedAt: null,
    extUnlocked: false,
  },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('アセスメント入力', () => {
  beforeEach(() => {
    auth.session = { access_token: 'test-token' };
    window.localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { assessedOn: string; unlockExt: boolean; data: typeof assessment.data };
        return jsonResponse({ assessment: { ...assessment, assessedOn: body.assessedOn, unlockExt: body.unlockExt, data: body.data, updatedAt: '2026-09-12T00:01:00.000Z' } });
      }
      return jsonResponse({ assessment });
    }));
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('1画面内にジャンプナビ、全入力セクション、固定の不足案内を表示する', async () => {
    renderAssessmentPage();

    expect(await screen.findByRole('heading', { name: 'ゆいちゃんのアセスメント' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '入力項目' })).toHaveTextContent('ラインウォーク');
    // ご家庭のお困り度・コーチ所見メモは廃止した（2026-10-21）。
    expect(screen.queryByRole('region', { name: /お困り度/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /所見メモ/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ラインウォークのLv' })).toHaveAttribute('href', '#assessment-post');
    expect(screen.getByRole('button', { name: 'レポートを作る' })).toBeDisabled();
  });

  it('LvとLv0を選択し、800ms後に全体を自動保存する', async () => {
    renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    const levelSelect = within(exerciseSection).getByLabelText('到達');
    fireEvent.change(levelSelect, { target: { value: '3' } });
    expect(levelSelect).toHaveValue('3');
    const eyehSelect = within(screen.getByRole('region', { name: 'お手玉キャッチ' })).getByLabelText('到達');
    fireEvent.change(eyehSelect, { target: { value: '0' } });

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patchCall).toBeDefined();
      const body = JSON.parse(String(patchCall?.[1]?.body)) as { data: { lv: { post?: number; eyeh?: number } } };
      expect(body.data.lv).toEqual({ post: 3, eyeh: 0 });
    }, { timeout: 2000 });
  });

  it('未保存のままヘッダーから移動しようとすると確認を出す', async () => {
    renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    fireEvent.change(within(exerciseSection).getByLabelText('到達'), { target: { value: '3' } });

    fireEvent.click(screen.getByRole('link', { name: '担当の子ども' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('保存が終わっていません');
    expect(within(dialog).getByRole('button', { name: '保存して移動' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '保存せずに移動' })).toBeInTheDocument();
  });

  it('「保存せずに移動」を選んだら、離脱時にも保存を送らない', async () => {
    const { unmount } = renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    fireEvent.change(within(exerciseSection).getByLabelText('到達'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('link', { name: '担当の子ども' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '保存せずに移動' }));
    unmount();

    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    // 端末には残しておき、次に開いたときに復元を提案できるようにする。
    expect(window.localStorage.getItem('papamo:assessment:assessment-1')).not.toBeNull();
  });

  it('「いったん閉じる」は保存を終えてから子どもページへ移る', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/assessments/:id" element={<AssessmentPage />} />
        <Route path="/children/:id" element={<p>子どもページです</p>} />
      </Routes>,
      { route: '/assessments/assessment-1' },
    );
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    fireEvent.change(within(exerciseSection).getByLabelText('到達'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'いったん閉じる' }));

    expect(await screen.findByText('子どもページです')).toBeInTheDocument();
    const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(JSON.parse(String(patchCall?.[1]?.body)).data.lv.post).toBe(3);
  });

  it('完了前なら4・5種目目の開放を取り消し、入力済みのLvも消す', async () => {
    renderAssessmentPage();
    const unlock = await screen.findByRole('checkbox', { name: /この回から4・5種目目も記録する/ });
    fireEvent.click(unlock);

    const extSection = await screen.findByRole('region', { name: 'あしあとものまね' });
    fireEvent.change(within(extSection).getByLabelText('到達'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /この回から4・5種目目も記録する/ }));

    expect(screen.queryByRole('region', { name: 'あしあとものまね' })).not.toBeInTheDocument();
    await waitFor(() => {
      const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH');
      const last = JSON.parse(String(patchCalls.at(-1)?.[1]?.body)) as { unlockExt: boolean; data: { lv: Record<string, number> } };
      expect(last.unlockExt).toBe(false);
      expect(last.data.lv.sacc).toBeUndefined();
    }, { timeout: 2000 });
  });

  it('回答シートの行を貼ると取り込む内容を確かめられ、取り込むと各欄に入る', async () => {
    renderAssessmentPage();
    fireEvent.click(await screen.findByRole('button', { name: '事前アンケートから取り込む' }));

    const dialog = screen.getByRole('dialog', { name: '事前アンケートから取り込む' });
    fireEvent.change(within(dialog).getByLabelText('コピーした回答のセル'), { target: { value: surveyRow() } });

    const preview = within(dialog).getByRole('region', { name: '取り込む内容' });
    expect(preview).toHaveTextContent('取り込み先ゆいちゃんの第1回アセスメント');
    expect(preview).toHaveTextContent('お困りごと姿勢がすぐ崩れる／机に伏せる・寝転がる、ボールを投げる・受けるのが苦手');
    expect(preview).toHaveTextContent('目標に追加球技が上手になる、姿勢よく座れるようになる');
    expect(preview).not.toHaveTextContent('取り込まない回答');
    fireEvent.click(within(dialog).getByRole('button', { name: 'この内容で取り込む' }));

    const troubles = screen.getByRole('region', { name: '3.お子さまのお困りごと' });
    expect(within(troubles).getByRole('checkbox', { name: /ボールを投げる・受けるのが苦手/ })).toBeChecked();
    const goals = screen.getByRole('region', { name: '4.ご家族・本人の目標' });
    expect(within(goals).getByRole('textbox', { name: '目標 1' })).toHaveValue('球技が上手になる');
    expect(within(goals).getByRole('textbox', { name: '目標 2' })).toHaveValue('姿勢よく座れるようになる');
    expect(within(goals).getByRole('textbox', { name: '目標 1' })).toHaveAccessibleDescription(/候補：.*球技が上手になる/);
    expect(within(goals).getByRole('textbox', { name: '目標 2' })).toHaveAccessibleDescription(/候補：.*姿勢よく座れるようになる/);

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      const body = assessmentPatchRequestSchema.parse(JSON.parse(String(patchCall?.[1]?.body)));
      expect(body.data.troubles).toEqual(['姿勢がすぐ崩れる／机に伏せる・寝転がる', 'ボールを投げる・受けるのが苦手']);
      expect(body.data.copm?.map(({ text }) => text)).toEqual(['球技が上手になる', '姿勢よく座れるようになる']);
      // 選んだ項目から入れた行は、その候補を持つ。
      expect(body.data.copm?.map(({ wantId }) => wantId)).toEqual(['w9', 'w18']);
      expect(body.data).not.toHaveProperty('wants');
    }, { timeout: 2000 });
  });

  it('取り込んだあとは、通知の「元に戻す」で取り込む前の入力に戻せる', async () => {
    renderAssessmentPage();
    const troubles = await screen.findByRole('region', { name: '3.お子さまのお困りごと' });
    fireEvent.click(within(troubles).getByRole('checkbox', { name: /忘れ物・なくし物が多い/ }));

    fireEvent.click(screen.getByRole('button', { name: '事前アンケートから取り込む' }));
    const dialog = screen.getByRole('dialog', { name: '事前アンケートから取り込む' });
    fireEvent.change(within(dialog).getByLabelText('コピーした回答のセル'), { target: { value: surveyRow() } });
    // 手で入れた内容が置き換わることは、取り込む前に知らせる。
    expect(within(dialog).getByRole('region', { name: '取り込む内容' })).toHaveTextContent('いま入力されているお困りごとは、この回答で置き換わります。');
    fireEvent.click(within(dialog).getByRole('button', { name: 'この内容で取り込む' }));
    expect(within(troubles).getByRole('checkbox', { name: /忘れ物・なくし物が多い/ })).not.toBeChecked();

    fireEvent.click(await screen.findByRole('button', { name: '元に戻す' }));
    expect(within(troubles).getByRole('checkbox', { name: /忘れ物・なくし物が多い/ })).toBeChecked();
    expect(within(troubles).getByRole('checkbox', { name: /ボールを投げる・受けるのが苦手/ })).not.toBeChecked();
    expect(screen.queryByRole('textbox', { name: '目標 1' })).not.toBeInTheDocument();
  });

  it('9つのセルでない貼り付けは止め、選択肢に無い回答は取り込む前に示す', async () => {
    renderAssessmentPage();
    fireEvent.click(await screen.findByRole('button', { name: '事前アンケートから取り込む' }));
    const dialog = screen.getByRole('dialog', { name: '事前アンケートから取り込む' });
    const textarea = within(dialog).getByLabelText('コピーした回答のセル');

    fireEvent.change(textarea, { target: { value: surveyRow().split('\t').slice(1).join('\t') } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('「①学習・見る・手を使う」から「④気持ち・対人」までの9つのセルをコピーしてください');
    expect(within(dialog).getByRole('button', { name: 'この内容で取り込む' })).toBeDisabled();

    fireEvent.change(textarea, { target: { value: surveyRow({ '①学習・見る・手を使う': '姿勢を安定させたい' }) } });
    expect(within(dialog).getByRole('region', { name: '取り込む内容' })).toHaveTextContent('選択肢に無いお困りごと：姿勢を安定させたい');
    expect(within(dialog).getByRole('button', { name: 'この内容で取り込む' })).toBeEnabled();
  });

  it('できるようになりたいことは8つまで目標に入れ、超えた分と次の目標に選ばない分を取り込む前に示す', async () => {
    renderAssessmentPage();
    fireEvent.click(await screen.findByRole('button', { name: '事前アンケートから取り込む' }));
    const dialog = screen.getByRole('dialog', { name: '事前アンケートから取り込む' });
    fireEvent.change(within(dialog).getByLabelText('コピーした回答のセル'), { target: { value: surveyRow({
      '①運動面': '縄跳びが跳べるようになる, 鉄棒ができるようになる, 跳び箱が跳べるようになる, 自転車に乗れるようになる, 泳げるようになる',
      '②学習面': '字をきれいに書けるようになる, 板書を写すのが間に合うようになる',
      '③生活': 'お箸が上手に使えるようになる',
      '④気持ち・対人': '友だちと一緒に遊べるようになる, 人の話を最後まで聞けるようになる',
    }) } });

    const preview = within(dialog).getByRole('region', { name: '取り込む内容' });
    expect(preview).toHaveTextContent('次の3か月の目標は4つまでのため、泳げるようになる、字をきれいに書けるようになる、板書を写すのが間に合うようになる、お箸が上手に使えるようになるは選ばずに入れます');
    expect(preview).toHaveTextContent('取り込まない回答目標の上限（8つ）を超えたできるようになりたいこと：友だちと一緒に遊べるようになる、人の話を最後まで聞けるようになる');
    fireEvent.click(within(dialog).getByRole('button', { name: 'この内容で取り込む' }));

    const goals = screen.getByRole('region', { name: '4.ご家族・本人の目標' });
    expect(within(goals).getByRole('textbox', { name: '目標 8' })).toHaveValue('お箸が上手に使えるようになる');
    expect(within(goals).queryByRole('textbox', { name: '目標 9' })).not.toBeInTheDocument();
  });

  it('2回目以降は事前アンケートの取り込みを出さない', async () => {
    vi.mocked(fetch).mockImplementation(async () => jsonResponse({
      assessment: {
        ...assessment,
        seqNo: 2,
        prevAssessmentId: 'assessment-0',
        previous: { id: 'assessment-0', seqNo: 1, assessedOn: '2026-06-12', status: 'done', lv: {}, troubles: [], engagement: {}, copm: [] },
      },
    }));

    renderAssessmentPage();
    await screen.findByRole('region', { name: '3.お子さまのお困りごと' });
    expect(screen.queryByRole('button', { name: '事前アンケートから取り込む' })).not.toBeInTheDocument();
  });

  it('「目標を追加」で候補を選ぶと、仮の文言の目標が増えて文言欄から書き換えられる', async () => {
    renderAssessmentPage();
    const goalsSection = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    // 候補はチェックの一覧として常には並べない。
    expect(within(goalsSection).queryByRole('checkbox')).not.toBeInTheDocument();

    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標を追加' }));
    const dialog = screen.getByRole('dialog', { name: '目標を追加' });
    fireEvent.click(within(dialog).getByRole('button', { name: /縄跳びが跳べるようになる/ }));

    expect(screen.queryByRole('dialog', { name: '目標を追加' })).not.toBeInTheDocument();
    const goal = within(goalsSection).getByRole('textbox', { name: '目標 1' });
    expect(goal).toHaveValue('縄跳びが跳べるようになる');
    expect(goal).toHaveFocus();

    // 同じ候補をもう一度選んでも、そのまま目標が増えるだけ。
    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: /縄跳びが跳べるようになる/ }));
    expect(within(goalsSection).getByRole('textbox', { name: '目標 2' })).toHaveValue('縄跳びが跳べるようになる');
  });

  it('候補から足した目標は、書き換えても候補を薄く添えて保存し、「外す」で外せる', async () => {
    renderAssessmentPage();
    const goalsSection = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: /縄跳びが跳べるようになる/ }));
    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: '候補を使わずに書く' }));

    const goal = within(goalsSection).getByRole('textbox', { name: '目標 1' });
    fireEvent.change(goal, { target: { value: '前とびを10回続けて跳べる' } });
    expect(goal).toHaveAccessibleDescription(/候補：.*縄跳びが跳べるようになる/);
    // 候補を使わずに書いた行には、候補も「外す」も出さない。
    expect(within(goalsSection).getByRole('textbox', { name: '目標 2' })).not.toHaveAccessibleDescription();
    expect(within(goalsSection).queryByRole('button', { name: '目標2の候補を外す' })).not.toBeInTheDocument();

    const patchedCopm = () => {
      const patchCalls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PATCH');
      return assessmentPatchRequestSchema.parse(JSON.parse(String(patchCalls.at(-1)?.[1]?.body))).data.copm;
    };
    await waitFor(() => {
      expect(patchedCopm()?.map(({ text, wantId }) => ({ text, wantId }))).toEqual([
        { text: '前とびを10回続けて跳べる', wantId: 'w1' },
        { text: '', wantId: undefined },
      ]);
    }, { timeout: 3000 });

    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標1の候補を外す' }));
    expect(goal).not.toHaveAccessibleDescription();
    expect(goal).toHaveFocus();
    expect(goal).toHaveValue('前とびを10回続けて跳べる');
    await waitFor(() => {
      expect(patchedCopm()?.[0]).not.toHaveProperty('wantId');
    }, { timeout: 3000 });
  });

  it('「目標を追加」でキャンセルすると目標は増えない', async () => {
    renderAssessmentPage();
    const goalsSection = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    fireEvent.click(within(goalsSection).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: 'キャンセル' }));

    expect(screen.queryByRole('dialog', { name: '目標を追加' })).not.toBeInTheDocument();
    expect(within(goalsSection).queryByRole('textbox', { name: '目標 1' })).not.toBeInTheDocument();
  });

  it('取り組みの発達を記録できる', async () => {
    renderAssessmentPage();
    const section = await screen.findByRole('region', { name: '2.取り組みの発達' });
    // 環境調整（今回きいた条件）は廃止した（2026-10-14）。
    expect(within(section).queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.change(within(section).getByLabelText(/参加の持続/), { target: { value: '3' } });

    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      const body = JSON.parse(String(patchCall?.[1]?.body)) as { data: Record<string, unknown> & { engagement: Record<string, number> } };
      expect(body.data.engagement.dur).toBe(3);
      expect(body.data).not.toHaveProperty('envSupports');
    }, { timeout: 2000 });
  });

  it('到達レベルは帯ごとに区切ったドロップダウンで、前回のLvに印を付ける', async () => {
    vi.mocked(fetch).mockImplementation(async () => jsonResponse({
      assessment: {
        ...assessment,
        seqNo: 2,
        previous: { id: 'assessment-0', seqNo: 1, assessedOn: '2026-06-12', status: 'done', lv: { post: 10 }, troubles: [], engagement: {}, copm: [] },
      },
    }));

    renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    const levelSelect = within(exerciseSection).getByLabelText('到達');

    expect(levelSelect).toHaveValue('');
    expect(within(levelSelect).getByRole('group', { name: /17cm一巡/ })).toBeInTheDocument();
    expect(within(levelSelect).getByRole('group', { name: /8\.5cm一巡/ })).toBeInTheDocument();
    expect(within(levelSelect).getByRole('option', { name: /^Lv10(?!\d)/ })).toHaveTextContent('（前回）');
  });

  it('初回の到達レベルは未選択から始め、前回の印を出さない', async () => {
    renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    const levelSelect = within(exerciseSection).getByLabelText('到達');

    expect(levelSelect).toHaveValue('');
    expect(within(levelSelect).queryByText(/（前回）/)).not.toBeInTheDocument();
  });

  it('実施不可を Lv0 として記録でき、未実施の選択肢は出さない', async () => {
    renderAssessmentPage();
    const exerciseSection = await screen.findByRole('region', { name: 'ラインウォーク' });
    const levelSelect = within(exerciseSection).getByLabelText('到達');
    expect(within(levelSelect).queryByRole('option', { name: /未実施/ })).not.toBeInTheDocument();
    expect(within(levelSelect).getByRole('option', { name: 'Lv0\u3000実施不可' })).toHaveValue('0');
    fireEvent.change(levelSelect, { target: { value: '0' } });

    expect(within(exerciseSection).getByText('Lv0', { selector: 'strong' })).toBeInTheDocument();
    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      const body = JSON.parse(String(patchCall?.[1]?.body)) as { data: { lv: { post?: number } } };
      expect(body.data.lv.post).toBe(0);
    }, { timeout: 2000 });
  });

  it('作っただけの下書きは確認なしで破棄する', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/assessments/:id" element={<AssessmentPage />} />
        <Route path="/children/:id" element={<p>子どもページです</p>} />
      </Routes>,
      { route: '/assessments/assessment-1' },
    );

    fireEvent.click(await screen.findByRole('button', { name: '下書きを破棄' }));

    expect(await screen.findByText('子どもページです')).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true);
  });

  it('お困りごとだけ選んだ下書きでも、破棄の前に確認を出す', async () => {
    renderAssessmentPage();
    const troubles = await screen.findByRole('region', { name: '3.お子さまのお困りごと' });
    fireEvent.click(within(troubles).getByRole('checkbox', { name: /よく物にぶつかる・つまずく/ }));

    fireEvent.click(screen.getByRole('button', { name: '下書きを破棄' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('下書きを破棄しますか？');
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('共有先で削除済みになったアセスメントは担当一覧へ戻す', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      error: { code: 'not_found', message: 'アセスメントが見つかりません。' },
    }, 404)));
    renderWithProviders(
      <Routes>
        <Route path="/assessments/:id" element={<AssessmentPage />} />
        <Route path="/" element={<p>担当一覧へ戻りました</p>} />
      </Routes>,
      { route: '/assessments/assessment-1' },
    );

    expect(await screen.findByText('担当一覧へ戻りました')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('削除されたため');
  });
});

const completedData = {
  ...assessment.data,
  lv: { post: 3, eyeh: 4, hand: 5 },
  troubles: ['よく物にぶつかる・つまずく'],
};
const completedAssessment = {
  ...assessment,
  status: 'done' as const,
  completedAt: '2026-09-12T00:00:00.000Z',
  data: completedData,
  reported: { assessedOn: '2026-09-12', unlockExt: false, data: completedData },
};

describe('アセスメント入力：保存が止まらないこと', () => {
  beforeEach(() => {
    auth.session = { access_token: 'test-token' };
    window.localStorage.clear();
    // API と同じスキーマで検証し、通らない保存は 400 を返す。
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        if (!assessmentPatchRequestSchema.safeParse(body).success) {
          return jsonResponse({ error: { code: 'validation', message: 'アセスメントの入力内容を確認してください。' } }, 400);
        }
        return jsonResponse({ assessment: { ...assessment, data: body.data, updatedAt: '2026-09-12T00:01:00.000Z' } });
      }
      return jsonResponse({ assessment });
    }));
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('ログインの更新でセッションが差し替わっても、入力中の内容を読み直して消さない', async () => {
    const tree = () => (
      <MemoryRouter initialEntries={['/assessments/assessment-1']}>
        <MeProvider me={testCoach} setMe={() => undefined}>
          <ToastProvider>
            <UnsavedChangesProvider>
              <Routes><Route path="/assessments/:id" element={<AssessmentPage />} /></Routes>
            </UnsavedChangesProvider>
          </ToastProvider>
        </MeProvider>
      </MemoryRouter>
    );
    const view = render(tree());
    const note = within(await screen.findByRole('region', { name: 'ラインウォーク' })).getByLabelText('見えた動作（自由記入）');
    fireEvent.change(note, { target: { value: '入力途中のメモ' } });

    auth.session = { access_token: 'refreshed-token' };
    view.rerender(tree());

    expect(within(screen.getByRole('region', { name: 'ラインウォーク' })).getByLabelText('見えた動作（自由記入）')).toHaveValue('入力途中のメモ');
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => !init?.method)).toHaveLength(1);
    await waitFor(() => {
      const patchCall = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(JSON.parse(String(patchCall?.[1]?.body)).data.observationNotes.post).toBe('入力途中のメモ');
    }, { timeout: 3000 });
  });

  it('目標を追加しただけでは保存を止めず、レポート作成前の不足として案内する', async () => {
    renderAssessmentPage();
    const goals = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    fireEvent.click(within(goals).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: '候補を使わずに書く' }));
    expect(within(goals).getByRole('textbox', { name: '目標 1' })).toHaveValue('');

    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true);
    }, { timeout: 2000 });
    await waitFor(() => expect(screen.getByText(/保存済み/)).toBeInTheDocument());
    expect(screen.queryByText('アセスメントの入力内容を確認してください。')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '目標1の文言' })).toHaveAttribute('href', '#copm-text-0');
    expect(within(goals).getByLabelText('目標 1')).toHaveAttribute('maxLength', '100');
  });

  it('初回は目標ごとにツール導入前の前回の点数を選べ、片方だけならレポート作成前の不足として案内する', async () => {
    const goal = { text: 'ひとりで靴をはける', memo: '', performance: 5, satisfaction: 5, importance: 5 };
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { data: typeof assessment.data };
        return jsonResponse({ assessment: { ...assessment, data: body.data, updatedAt: '2026-09-12T00:01:00.000Z' } });
      }
      return jsonResponse({ assessment: { ...assessment, data: { ...assessment.data, copm: [goal] } } });
    });

    renderAssessmentPage();
    const goals = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    fireEvent.change(within(goals).getByLabelText('前回の遂行度'), { target: { value: '4' } });

    expect(screen.getByRole('link', { name: '目標1の前回の点数' })).toHaveAttribute('href', '#copm-baseline-satisfaction-0');
    await waitFor(() => {
      const patch = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patch).toBeDefined();
      const body = assessmentPatchRequestSchema.parse(JSON.parse(String(patch?.[1]?.body)));
      expect(body.data.copm?.[0]?.baseline).toEqual({ performance: 4 });
    }, { timeout: 2000 });

    fireEvent.change(within(goals).getByLabelText('前回の満足度'), { target: { value: '3' } });
    expect(screen.queryByRole('link', { name: '目標1の前回の点数' })).not.toBeInTheDocument();
  });

  it('2回目以降は前回の点数の欄を出さず、前回の回の採点を示す', async () => {
    const goal = { text: 'ひとりで靴をはける', memo: '', performance: 5, satisfaction: 5, importance: 5 };
    vi.mocked(fetch).mockImplementation(async () => jsonResponse({
      assessment: {
        ...assessment,
        seqNo: 2,
        prevAssessmentId: 'assessment-0',
        data: { ...assessment.data, copm: [goal] },
        previous: { id: 'assessment-0', seqNo: 1, assessedOn: '2026-06-12', status: 'done', lv: {}, troubles: [], engagement: {}, copm: [{ ...goal, performance: 3 }] },
      },
    }));

    renderAssessmentPage();
    const goals = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    expect(within(goals).queryByLabelText('前回の遂行度')).not.toBeInTheDocument();
    expect(within(goals).getByText('前回 3')).toBeInTheDocument();
    expect(within(goals).getByLabelText('目標 1')).toHaveAttribute('readonly');
    expect(within(goals).queryByRole('button', { name: 'この目標を削除' })).not.toBeInTheDocument();
  });

  it('前回4件と新規4件を表示し、次の目標を4件まで入れ替えて自動保存する', async () => {
    const previousGoals = Array.from({ length: 4 }, (_, index) => ({ ...emptyCopmGoal(`前の目標${index}`), id: `old-${index}` }));
    const nextGoals = Array.from({ length: 4 }, (_, index) => ({ ...emptyCopmGoal(`新しい目標${index}`), id: `new-${index}`, continueNext: true }));
    const current = {
      ...assessment, seqNo: 2, prevAssessmentId: 'assessment-0',
      data: { ...assessment.data, copm: [...previousGoals.map((goal) => ({ ...goal, continueNext: false })), ...nextGoals] },
      previous: { id: 'assessment-0', seqNo: 1, assessedOn: '2026-06-12', status: 'done', lv: {}, troubles: [], engagement: {}, copm: previousGoals },
    };
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      const data = init?.method === 'PATCH' ? (JSON.parse(String(init.body)) as { data: AssessmentData }).data : current.data;
      return jsonResponse({ assessment: { ...current, data } });
    });
    renderAssessmentPage();
    const goals = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    expect(within(goals).getByLabelText('目標 1')).toHaveAttribute('readonly');
    expect(within(goals).getByLabelText('目標 5')).not.toHaveAttribute('readonly');
    expect(within(goals).getAllByRole('button', { name: 'この目標を削除' })).toHaveLength(4);
    expect(within(goals).queryByRole('button', { name: '目標を追加' })).not.toBeInTheDocument();
    const checks = within(goals).getAllByRole('checkbox', { name: '次の3か月の目標にする' });
    expect(checks).toHaveLength(8);
    expect(checks[0]).toBeEnabled();
    fireEvent.click(checks[0]!);
    expect(checks[0]).not.toBeChecked();
    expect(within(goals).getByRole('alert')).toHaveTextContent('次の3か月の目標は最大4件です。ほかの目標のチェックを外してから選んでください。');
    expect(checks[0]).toHaveAttribute('aria-describedby', 'copm-next-help copm-next-limit-0');
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    fireEvent.click(checks[4]!);
    expect(within(goals).queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(checks[0]!);
    expect(within(goals).getByRole('status')).toHaveTextContent('4 / 4件');
    await waitFor(() => {
      const patch = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
      expect(patch).toBeDefined();
      const body = assessmentPatchRequestSchema.parse(JSON.parse(String(patch?.[1]?.body)));
      expect(body.data.copm?.[0]?.continueNext).toBe(true);
      expect(body.data.copm?.[4]?.continueNext).toBe(false);
    }, { timeout: 2000 });
  });

  it('目標が4件選ばれていても新しい行を追加でき、追加した行は未選択にする', async () => {
    const copm = Array.from({ length: 4 }, (_, index) => ({ ...emptyCopmGoal(`目標${index}`), id: `goal-${index}` }));
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ assessment: { ...assessment, data: { ...assessment.data, copm } } }));
    renderAssessmentPage();
    const goals = await screen.findByRole('region', { name: '4.ご家族・本人の目標' });
    fireEvent.click(within(goals).getByRole('button', { name: '目標を追加' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '目標を追加' })).getByRole('button', { name: '候補を使わずに書く' }));
    expect(within(goals).getByLabelText('目標 5')).toHaveValue('');
    const checks = within(goals).getAllByRole('checkbox', { name: '次の3か月の目標にする' });
    expect(checks[4]).not.toBeChecked();
    expect(checks[4]).toBeEnabled();
    fireEvent.click(checks[4]!);
    expect(checks[4]).not.toBeChecked();
    expect(within(goals).getByRole('alert')).toHaveTextContent('次の3か月の目標は最大4件です。');
    expect(within(goals).getByRole('status')).toHaveTextContent('4 / 4件');
  });

  it('実施日を消しても、保存できない値にはしない', async () => {
    renderAssessmentPage();
    const date = await screen.findByLabelText('実施日');
    fireEvent.change(date, { target: { value: '' } });

    expect(date).toHaveValue('2026-09-12');
  });
});

describe('アセスメント入力：完了済みの回とレポート', () => {
  beforeEach(() => {
    auth.session = { access_token: 'test-token' };
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  function stubCompleted(current: typeof completedAssessment) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/revert')) {
        return jsonResponse({ assessment: { ...completedAssessment, updatedAt: '2026-09-12T00:02:00.000Z' } });
      }
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ assessment: { ...current, data: body.data, updatedAt: '2026-09-12T00:01:00.000Z' } });
      }
      return jsonResponse({ assessment: current });
    }));
  }

  it('レポートに反映済みなら「レポートを見る」だけを出す', async () => {
    stubCompleted(completedAssessment);
    renderAssessmentPage();

    expect(await screen.findByText('レポートは最新の入力内容で作成済みです')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'レポートを見る' })).toHaveAttribute('href', '/reports/assessment-1');
    expect(screen.queryByRole('button', { name: 'レポートを更新' })).not.toBeInTheDocument();
  });

  it('編集するとレポートへ未反映の項目を示し、更新ボタンを出す', async () => {
    stubCompleted(completedAssessment);
    renderAssessmentPage();
    const troubles = await screen.findByRole('region', { name: '3.お子さまのお困りごと' });
    fireEvent.click(within(troubles).getByRole('checkbox', { name: /忘れ物・なくし物が多い/ }));

    const notice = await screen.findByText('レポート作成後に変更した項目があります');
    expect(notice.closest('[role="status"]')).toHaveTextContent('お困りごと');
    expect(within(screen.getByRole('navigation', { name: '入力項目' })).getByRole('link', { name: /お困りごと/ })).toHaveTextContent('未反映');
    expect(screen.getByRole('button', { name: 'レポートを更新' })).toBeInTheDocument();
    // 自動保存は入力だけを送る（レポートの作り直しは complete を押したときだけ）。
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true);
    }, { timeout: 3000 });
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/complete'))).toBe(false);
  });

  it('レポート作成時の内容に戻せる', async () => {
    stubCompleted({ ...completedAssessment, data: { ...completedData, observationNotes: { post: '未反映の所見' } } });
    renderAssessmentPage();

    fireEvent.click(await screen.findByRole('button', { name: 'レポート作成時の内容に戻す' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '作成時の内容に戻す' }));

    await waitFor(() => expect(within(screen.getByRole('region', { name: 'ラインウォーク' })).getByLabelText('見えた動作（自由記入）')).toHaveValue(''));
    const revertCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/revert'));
    expect(JSON.parse(String(revertCall?.[1]?.body))).toEqual({ updatedAt: completedAssessment.updatedAt });
    expect(screen.queryByText('レポート作成後に変更した項目があります')).not.toBeInTheDocument();
  });
});

const SURVEY_COLUMN_LABELS = [...SURVEY_TROUBLE_COLUMNS, ...SURVEY_WANT_COLUMNS].map((column) => column.label);

/** 事前アンケートの回答シートから1人分の9つのセルをコピーしたときの内容（タブ区切り）。 */
function surveyRow(overrides: Partial<Record<(typeof SURVEY_COLUMN_LABELS)[number], string>> = {}) {
  const values: Partial<Record<(typeof SURVEY_COLUMN_LABELS)[number], string>> = {
    // Googleフォームのチェックボックスは、選んだ選択肢の文言を「, 」でつないで入れる。設問はカテゴリ・区分ごとの列に分かれる。
    '③姿勢・身体の使い方': '姿勢がすぐ崩れる／机に伏せる・寝転がる',
    '④運動・手先の不器用さ': 'ボールを投げる・受けるのが苦手',
    '①運動面': '球技が上手になる',
    '③生活': '姿勢よく座れるようになる',
    ...overrides,
  };
  return SURVEY_COLUMN_LABELS.map((label) => values[label] ?? '').join('\t');
}

function renderAssessmentPage() {
  return renderWithProviders(<AssessmentPage />, { route: '/assessments/assessment-1', path: '/assessments/:id' });
}
