import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { MeResponse } from '@papamo/shared';

import { apiRequest, ApiClientError, setUnauthorizedHandler } from './api/client';
import { DriveSaveProvider } from './app/DriveSaveContext';
import { MeProvider, useMe } from './app/MeContext';
import { UnsavedChangesProvider } from './app/UnsavedChangesContext';
import { SupabaseAuthProvider, useAuth } from './auth/SupabaseAuthProvider';
import { AuthErrorNotice } from './components/AuthErrorNotice';
import { PageSkeleton } from './components/PageSkeleton';
import { ToastProvider } from './components/Toast';

const HomePage = lazy(() => import('./pages/HomePage').then((module) => ({ default: module.HomePage })));
const LoginPage = lazy(() => import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage').then((module) => ({ default: module.OnboardingPage })));
const NewChildPage = lazy(() => import('./pages/NewChildPage').then((module) => ({ default: module.NewChildPage })));
const ChildPage = lazy(() => import('./pages/ChildPage').then((module) => ({ default: module.ChildPage })));
const AssessmentPage = lazy(() => import('./pages/AssessmentPage').then((module) => ({ default: module.AssessmentPage })));
const ReportPage = lazy(() => import('./pages/ReportPage').then((module) => ({ default: module.ReportPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((module) => ({ default: module.ProfilePage })));
const DriveFolderPage = lazy(() => import('./pages/DriveFolderPage').then((module) => ({ default: module.DriveFolderPage })));
const AdminChildrenPage = lazy(() => import('./pages/AdminChildrenPage').then((module) => ({ default: module.AdminChildrenPage })));
const AdminNewChildPage = lazy(() => import('./pages/AdminNewChildPage').then((module) => ({ default: module.AdminNewChildPage })));
const AdminChildPage = lazy(() => import('./pages/AdminChildPage').then((module) => ({ default: module.AdminChildPage })));
const AdminCoachesPage = lazy(() => import('./pages/AdminCoachesPage').then((module) => ({ default: module.AdminCoachesPage })));

/** セッション切れで中断した画面。再ログイン後にここへ戻す。 */
const RETURN_TO_KEY = 'papamo:returnTo';

function readReturnTo(): string | null {
  try {
    const path = window.sessionStorage.getItem(RETURN_TO_KEY);
    window.sessionStorage.removeItem(RETURN_TO_KEY);
    return path && path.startsWith('/') && !path.startsWith('//') ? path : null;
  } catch {
    return null;
  }
}

function rememberReturnTo(path: string) {
  try {
    window.sessionStorage.setItem(RETURN_TO_KEY, path);
  } catch {
    // プライベートブラウズなどで保存できない場合は復帰をあきらめる。
  }
}

/**
 * 画面を切り替えたら先頭から読み始められるようにする。
 * ページ内ジャンプ（#付き）は対象外なので、pathname の変化だけを見る。
 */
function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname]);
  return null;
}

function AuthenticatedLayout() {
  const { loading, session, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<ApiClientError | null>(null);
  const [meRetryKey, setMeRetryKey] = useState(0);
  const returnToChecked = useRef(false);

  const loginAgain = useCallback(() => {
    rememberReturnTo(`${window.location.pathname}${window.location.search}`);
    void signOut().then(() => navigate('/login', { replace: true }));
  }, [navigate, signOut]);

  useEffect(() => {
    setUnauthorizedHandler(setAuthError);
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (!session) return;
    let active = true;
    setLoadError(null);
    setAuthError(null);
    void apiRequest<MeResponse>('/me', session)
      .then((profile) => {
        if (active) {
          setMe(profile);
          setAuthError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!active || (caught instanceof ApiClientError && caught.status === 401)) return;
        setLoadError(caught instanceof Error ? caught.message : 'コーチ情報を取得できませんでした。');
      });
    return () => {
      active = false;
    };
  }, [meRetryKey, session]);

  // 再ログイン直後だけ、中断した画面へ戻す。
  useEffect(() => {
    if (!me || returnToChecked.current) return;
    returnToChecked.current = true;
    const returnTo = readReturnTo();
    if (returnTo && returnTo !== location.pathname) navigate(returnTo, { replace: true });
  }, [location.pathname, me, navigate]);

  if (loading) return <PageSkeleton label="ログイン状態を確認しています" />;
  if (!session) return <Navigate to="/login" replace />;
  if (authError && !me) {
    return (
      <AuthErrorNotice
        error={authError}
        fullPage
        onRetry={() => {
          setAuthError(null);
          setMeRetryKey((current) => current + 1);
        }}
        onLoginAgain={loginAgain}
      />
    );
  }
  if (loadError) {
    return (
      <main className="bootError" role="alert">
        <p>{loadError}</p>
        <button type="button" onClick={() => window.location.reload()}>もう一度読み込む</button>
        {/* 同じメールアドレスのコーチが別のアカウントで登録済みのとき（409）など、読み直しても直らない場合に別のアカウントへ切り替えられるように。 */}
        <button type="button" onClick={() => void signOut().then(() => navigate('/login', { replace: true }))}>ログアウト</button>
      </main>
    );
  }
  if (!me) return <PageSkeleton label="コーチ情報を読み込んでいます" />;

  return (
    <MeProvider me={me} setMe={setMe}>
      <ToastProvider>
        <UnsavedChangesProvider>
          <DriveSaveProvider>
            <ScrollToTop />
            {authError ? (
              <AuthErrorNotice
                error={authError}
                onRetry={() => {
                  setAuthError(null);
                  setMeRetryKey((current) => current + 1);
                }}
                onLoginAgain={loginAgain}
              />
            ) : null}
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </DriveSaveProvider>
        </UnsavedChangesProvider>
      </ToastProvider>
    </MeProvider>
  );
}

function OnboardedOnly() {
  const { me } = useMe();
  if (!me?.displayName) return <Navigate to="/onboarding" replace />;
  return <Outlet />;
}

/** 管理者（メニュー構築サイトと同じ人）だけが開ける画面。API でも同じ判定をする。 */
function AdminOnly() {
  const { me } = useMe();
  if (!me?.isAdmin) return <Navigate to="/" replace />;
  return <Outlet />;
}

export function App() {
  return (
    <SupabaseAuthProvider>
      <BrowserRouter>
        <Routes>
          <Route
            path="/login"
            element={
              <Suspense fallback={<PageSkeleton label="ログイン画面を読み込んでいます" />}>
                <LoginPage />
              </Suspense>
            }
          />
          <Route element={<AuthenticatedLayout />}>
            <Route path="/onboarding" element={<OnboardingPage />} />
            <Route element={<OnboardedOnly />}>
              <Route path="/" element={<HomePage />} />
              <Route path="/me" element={<ProfilePage />} />
              <Route path="/children/new" element={<NewChildPage />} />
              <Route path="/children/:id" element={<ChildPage />} />
              <Route path="/assessments/:id" element={<AssessmentPage />} />
              <Route path="/reports/:id" element={<ReportPage />} />
              {/* Googleドライブのフォルダを、開くたびにそろえてから開く（新しいタブで開く）。 */}
              <Route path="/children/:id/drive" element={<DriveFolderPage />} />
              <Route path="/drive" element={<DriveFolderPage />} />
              <Route element={<AdminOnly />}>
                <Route path="/admin" element={<AdminChildrenPage />} />
                <Route path="/admin/coaches" element={<AdminCoachesPage />} />
                <Route path="/admin/children/new" element={<AdminNewChildPage />} />
                <Route path="/admin/children/:id" element={<AdminChildPage />} />
              </Route>
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </SupabaseAuthProvider>
  );
}
