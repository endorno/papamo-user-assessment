import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { childDriveFolderResponseSchema, coachDriveFolderResponseSchema } from '@papamo/shared';
import { apiRequest, ApiClientError } from '../api/client';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { AppHeader } from '../components/AppHeader';
import styles from '../styles/page.module.css';
import { replaceWithExternalPage } from '../utils/external-navigation';

const OPEN_FAILED_MESSAGE = 'Googleドライブのフォルダを開けませんでした。少し待ってからもう一度お試しください。';

type OpenState =
  | { kind: 'opening' }
  | { kind: 'recreated'; url: string }
  | { kind: 'failed'; message: string };

/**
 * Googleドライブのフォルダを開く（新しいタブで開く前提）。
 *   /children/:id/drive：お子さまのフォルダ。/drive：自分のコーチフォルダ。
 * Drive のリンクを直接置かず、開くたびにサーバーでフォルダをそろえてから移る（無ければ作り、名前・場所を直し、
 * 消されていれば作り直す）。裏の処理が失敗していても、コーチがここから開けば直り、直せなければ理由を示す。
 */
export function DriveFolderPage() {
  const { id: childId } = useParams();
  const { session } = useAuth();
  const [state, setState] = useState<OpenState>({ kind: 'opening' });
  // トークンの更新で session が変わっても、開き直さない（StrictMode の二重実行も含めて1回だけ送る）。
  const startedRef = useRef(false);

  const open = useCallback(async () => {
    if (!session) return;
    setState({ kind: 'opening' });
    try {
      if (childId) {
        const opened = childDriveFolderResponseSchema.parse(
          await apiRequest<unknown>(`/children/${childId}/drive-folder`, session, { method: 'POST' }),
        );
        // 作り直したときは、前のフォルダのPDFが無いことを先に伝えてから開いてもらう。
        if (opened.recreated) {
          setState({ kind: 'recreated', url: opened.url });
          return;
        }
        replaceWithExternalPage(opened.url);
        return;
      }
      const opened = coachDriveFolderResponseSchema.parse(await apiRequest<unknown>('/me/drive-folder', session, { method: 'POST' }));
      replaceWithExternalPage(opened.url);
    } catch (caught) {
      setState({ kind: 'failed', message: caught instanceof ApiClientError ? caught.message : OPEN_FAILED_MESSAGE });
    }
  }, [childId, session]);

  useEffect(() => {
    if (startedRef.current || !session) return;
    startedRef.current = true;
    void open();
  }, [open, session]);

  const title = childId ? 'お子さまのGoogleドライブのフォルダ' : '自分のGoogleドライブのフォルダ';

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '担当の子ども', to: '/' }, { label: 'Googleドライブのフォルダ' }]} />
      <main className={styles.page}>
        <section className={`${styles.panel} ${styles.narrowPanel}`} aria-labelledby="drive-folder-title">
          <p className={styles.eyebrow}>Googleドライブ</p>
          <h1 id="drive-folder-title">{title}</h1>
          {state.kind === 'opening' ? (
            <div role="status">
              <p className={styles.lead}>Googleドライブのフォルダを開いています…</p>
              <p className={styles.muted}>フォルダの名前と場所を確かめてから開きます。数秒かかることがあります。</p>
            </div>
          ) : null}
          {state.kind === 'recreated' ? (
            <div role="status">
              <p className={styles.lead}><strong>フォルダが見つからなかったため、新しく作り直しました。</strong></p>
              <p className={styles.muted}>Googleドライブ上でゴミ箱へ移された可能性があります。前のフォルダにあったレポートのPDFは、それぞれのレポート画面を開くと新しいフォルダに保存し直されます。</p>
              <div className={styles.formActions}>
                <a className={styles.primaryButton} href={state.url}>フォルダを開く</a>
              </div>
            </div>
          ) : null}
          {state.kind === 'failed' ? (
            <>
              <p className={styles.formError} role="alert">{state.message}</p>
              <div className={styles.formActions}>
                <Link className={styles.secondaryButton} to={childId ? `/children/${childId}` : '/'}>{childId ? 'お子さまのページへ' : '一覧へ戻る'}</Link>
                <button className={styles.primaryButton} type="button" onClick={() => void open()}>もう一度試す</button>
              </div>
            </>
          ) : null}
        </section>
      </main>
    </div>
  );
}
