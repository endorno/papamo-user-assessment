import { useEffect, useRef, useState } from 'react';

import { adminCoachesResponseSchema, type AdminCoachSummary } from '@papamo/shared';
import { useAuth } from '../auth/SupabaseAuthProvider';
import { apiRequest } from './client';

const LOAD_ERROR = 'コーチの一覧を読み込めませんでした。';

/**
 * 管理画面のコーチ一覧（担当の人数つき）を、画面を開いたときに1回だけ読む。
 * コーチは数百名なので全員を読み、絞り込みは画面の側で行う。トークンの更新では読み直さない。
 */
export function useAdminCoaches() {
  const { session } = useAuth();
  const [state, setState] = useState<{ coaches: AdminCoachSummary[] | null; error: string | null }>({ coaches: null, error: null });
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const hasSession = Boolean(session);

  useEffect(() => {
    const currentSession = sessionRef.current;
    if (!hasSession || !currentSession) return;
    let active = true;
    void apiRequest<unknown>('/admin/coaches', currentSession)
      .then((response) => {
        const parsed = adminCoachesResponseSchema.safeParse(response);
        if (!parsed.success) throw new Error(LOAD_ERROR);
        if (active) setState({ coaches: parsed.data.coaches, error: null });
      })
      .catch((caught: unknown) => {
        if (active) setState({ coaches: null, error: caught instanceof Error ? caught.message : LOAD_ERROR });
      });
    return () => {
      active = false;
    };
  }, [hasSession]);

  return state;
}
