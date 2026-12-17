import { useNavigate } from 'react-router';

import { childViewSchema, type ChildCreateRequest } from '@papamo/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { AppHeader } from '../components/AppHeader';
import { ChildRegistrationForm } from '../components/ChildRegistrationForm';
import { useToast } from '../components/Toast';
import { honorificLabel } from '../utils/display';
import styles from '../styles/page.module.css';

/** コーチが自分の担当として登録する。管理者がほかのコーチをオーナーにして登録する画面は `AdminNewChildPage`。 */
export function NewChildPage() {
  const { session } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  async function register(values: ChildCreateRequest) {
    if (!session) return;
    const response = await apiRequest<unknown>('/children', session, { method: 'POST', body: JSON.stringify(values) });
    const parsed = childViewSchema.safeParse((response as { child?: unknown }).child);
    if (!parsed.success) throw new Error('登録結果を読み込めませんでした。');
    const child = parsed.data;
    showToast(`${child.name}${honorificLabel(child.honorific)}を登録しました。`, {
      action: { label: '続けて登録', onClick: () => void navigate('/children/new') },
    });
    navigate('/', { replace: true });
  }

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '担当の子ども', to: '/' }, { label: '新しいお子さまを登録' }]} />
      <main className={styles.page}>
        <div className={`${styles.pageInner} ${styles.formPage}`}>
          <header className={styles.formPageHeader}>
            <p className={styles.eyebrow}>子ども登録</p>
            <h1 id="new-child-title">新しいお子さまを登録</h1>
            <p>あとから修正できます。姓・生年月日・住所は入力しません。</p>
          </header>
          <ChildRegistrationForm titleId="new-child-title" onSubmit={register} cancelTo="/" />
        </div>
      </main>
    </div>
  );
}
