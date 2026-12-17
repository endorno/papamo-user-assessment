import { useState } from 'react';
import { useNavigate } from 'react-router';

import { adminChildDetailResponseSchema, type ChildCreateRequest } from '@papamo/shared';
import { useAdminCoaches } from '../api/admin';
import { apiRequest } from '../api/client';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { AppHeader } from '../components/AppHeader';
import { ChildRegistrationForm } from '../components/ChildRegistrationForm';
import { CoachCombobox } from '../components/CoachCombobox';
import { useToast } from '../components/Toast';
import { coachLabel, compareCoachLabels } from '../utils/admin';
import { honorificLabel } from '../utils/display';
import adminStyles from '../styles/admin.module.css';
import styles from '../styles/page.module.css';

/**
 * 管理画面：ほかのコーチをオーナーにしてお子さまを登録する（AGENTS.md §2.2）。オーナーは必須。
 * 登録した管理者は担当に入らないので、登録後は管理画面のお子さまの詳細へ移る。
 * コーチ向けの登録（`NewChildPage`）とは画面も API も分け、管理者だけの入力欄が増えてもあちらを複雑にしない。
 */
export function AdminNewChildPage() {
  const { session } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const directory = useAdminCoaches();
  const [ownerCoachId, setOwnerCoachId] = useState<string | null>(null);
  // 担当にできるのは表示名を登録したコーチだけ（担当一覧を開けるため）。
  const candidates = (directory.coaches ?? []).filter((coach) => coach.displayName).sort(compareCoachLabels);
  const owner = candidates.find((coach) => coach.id === ownerCoachId);

  async function register(values: ChildCreateRequest) {
    if (!session || !ownerCoachId) return;
    const response = await apiRequest<unknown>('/admin/children', session, {
      method: 'POST',
      body: JSON.stringify({ ...values, ownerCoachId }),
    });
    const parsed = adminChildDetailResponseSchema.safeParse(response);
    if (!parsed.success) throw new Error('登録結果を読み込めませんでした。');
    const { child } = parsed.data;
    showToast(`${child.name}${honorificLabel(child.honorific)}を${coachLabel(owner)}のお子さまとして登録しました。`, {
      action: { label: '続けて登録', onClick: () => void navigate('/admin/children/new') },
    });
    navigate(`/admin/children/${child.id}`, { replace: true });
  }

  const ownerField = (
    <div className={styles.formField}>
      <label id="child-owner-label" htmlFor="child-owner">オーナー（担当コーチ）</label>
      <CoachCombobox
        id="child-owner"
        coaches={candidates}
        value={ownerCoachId}
        selected={owner}
        onChange={setOwnerCoachId}
        describe={(coach) => `担当 ${coach.activeChildren}名`}
        unavailableMessage={directory.error}
      />
      <small>
        選んだコーチがオーナーになります。あなたは担当に入りません（直すときは詳細から自分を担当に追加します）。
        選べるのは、このツールに一度ログインして表示名を登録したコーチです。
      </small>
    </div>
  );

  return (
    <div className={styles.pageFrame}>
      <AppHeader breadcrumbs={[{ label: '担当の子ども', to: '/' }, { label: '管理', to: '/admin' }, { label: 'お子さまを登録' }]} />
      <main className={styles.page}>
        <div className={`${styles.pageInner} ${styles.formPage}`}>
          <header className={styles.formPageHeader}>
            <p className={adminStyles.adminEyebrow}>管理者</p>
            <h1 id="admin-new-child-title">ほかのコーチのお子さまを登録</h1>
            <p>オーナーにするコーチを選んで登録します。あとから修正できます。姓・生年月日・住所は入力しません。</p>
          </header>
          <ChildRegistrationForm
            titleId="admin-new-child-title"
            onSubmit={register}
            cancelTo="/admin"
            extraFields={ownerField}
            extraReady={Boolean(ownerCoachId)}
          />
        </div>
      </main>
    </div>
  );
}
