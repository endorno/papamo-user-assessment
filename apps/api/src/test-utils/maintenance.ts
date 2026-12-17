import type { Env } from '../env';
import { createApi } from '../index';
import type { FakeDrive } from './fake-drive';
import { testEnv } from './api-client';

/** 保守用API（routes/maintenance.ts）の結合テスト用。 */

export const MAINTENANCE_TOKEN = 'maintenance-token-for-tests-0123456789';
export const maintenanceEnv: Env = { ...testEnv, MAINTENANCE_TOKEN };

export type MaintenanceApi = ReturnType<typeof createApi>;

/** 保守用API はコーチのログインを使わないので、ログインの確認は本番と同じもののまま呼ぶ。 */
export function maintenanceApi(drive: FakeDrive | null = null): MaintenanceApi {
  return createApi(undefined, { drive: () => drive?.connection() ?? null });
}

export function callMaintenance(
  api: MaintenanceApi,
  path: string,
  { token = MAINTENANCE_TOKEN, env = maintenanceEnv, body }: { token?: string | null; env?: Env; body?: unknown } = {},
) {
  const headers = new Headers();
  if (token !== null) headers.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return api.fetch(new Request(`https://example.com/api/maintenance${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
}
