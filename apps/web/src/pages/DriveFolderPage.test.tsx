import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));
const navigation = vi.hoisted(() => ({ replaceWithExternalPage: vi.fn() }));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('../utils/external-navigation', () => navigation);

import { DriveFolderPage } from './DriveFolderPage';
import { renderWithProviders } from '../test-utils';

const CHILD_FOLDER = 'https://drive.google.com/drive/folders/child-folder';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function renderChildFolder() {
  return renderWithProviders(<DriveFolderPage />, { route: '/children/child-1/drive', path: '/children/:id/drive' });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.replaceWithExternalPage.mockReset();
});

describe('Googleドライブのフォルダを開く画面', () => {
  it('お子さまのフォルダをそろえてもらってから、Googleドライブへ移る（1回だけ送る）', async () => {
    const fetchMock = vi.fn(async () => json({ url: CHILD_FOLDER, recreated: false }));
    vi.stubGlobal('fetch', fetchMock);
    renderChildFolder();

    expect(screen.getByText('Googleドライブのフォルダを開いています…')).toBeInTheDocument();
    await waitFor(() => expect(navigation.replaceWithExternalPage).toHaveBeenCalledWith(CHILD_FOLDER));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(['/api/children/child-1/drive-folder', expect.objectContaining({ method: 'POST' })]);
  });

  it('フォルダを作り直したときは、そのことを伝えてから開いてもらう', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ url: CHILD_FOLDER, recreated: true })));
    renderChildFolder();

    expect(await screen.findByText('フォルダが見つからなかったため、新しく作り直しました。')).toBeInTheDocument();
    expect(screen.getByText(/レポート画面を開くと新しいフォルダに保存し直されます/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'フォルダを開く' })).toHaveAttribute('href', CHILD_FOLDER);
    expect(navigation.replaceWithExternalPage).not.toHaveBeenCalled();
  });

  it('開けなければサーバーの理由を見せ、もう一度試せる', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: { code: 'internal', message: 'Googleドライブが混み合っているか、一時的に応答していません。少し待ってからもう一度お試しください。' } }, 500))
      .mockResolvedValueOnce(json({ url: CHILD_FOLDER, recreated: false }));
    vi.stubGlobal('fetch', fetchMock);
    renderChildFolder();

    expect(await screen.findByRole('alert')).toHaveTextContent('Googleドライブが混み合っているか');
    expect(screen.getByRole('link', { name: 'お子さまのページへ' })).toHaveAttribute('href', '/children/child-1');

    fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' }));
    await waitFor(() => expect(navigation.replaceWithExternalPage).toHaveBeenCalledWith(CHILD_FOLDER));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('/drive では自分のコーチフォルダを開く', async () => {
    const fetchMock = vi.fn(async () => json({ url: 'https://drive.google.com/drive/folders/coach-folder' }));
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<DriveFolderPage />, { route: '/drive', path: '/drive' });

    await waitFor(() => expect(navigation.replaceWithExternalPage).toHaveBeenCalledWith('https://drive.google.com/drive/folders/coach-folder'));
    expect(fetchMock.mock.calls[0]).toEqual(['/api/me/drive-folder', expect.objectContaining({ method: 'POST' })]);
  });
});
