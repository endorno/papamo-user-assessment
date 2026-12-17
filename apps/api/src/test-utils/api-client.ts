import {
  assessmentCreateResponseSchema,
  assessmentResponseSchema,
  childResponseSchema,
} from '@papamo/shared';
import type { D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { expect } from 'vitest';

import type { Env } from '../env';
import { createApi } from '../index';
import { createAuthMiddleware } from '../middleware/auth';
import type { DriveConnector } from '../services/google-drive';
import type { ReportPdfRenderer } from '../services/report-pdf';

/** API 結合テスト用のクライアント。本番の JWKS 検証は差し替えず、テスト鍵の検証関数を注入する。 */

export const testEnv = env as Env & { TEST_MIGRATIONS: D1Migration[] };

export interface TestClient {
  api: ReturnType<typeof createApi>;
  token: string;
  coachId: string;
  email: string;
  /** このクライアントのリクエストに渡す環境。管理者のクライアントだけ許可リストに自分のメールを入れる。 */
  env: Env;
}

// .dev.vars に本物の鍵を置いた開発機でも、テストから Googleドライブへ書き込まないよう既定では切っておく。
const driveDisabled: DriveConnector = () => null;

/** `coachId`・`email` は、一括登録で先に入れたコーチとしてログインするときに渡す。 */
export async function createTestClient(
  { admin = false, coachId = crypto.randomUUID(), email = `${coachId}@example.com`, ...options }: {
    renderPdf?: ReportPdfRenderer;
    drive?: DriveConnector;
    admin?: boolean;
    coachId?: string;
    email?: string;
  } = {},
): Promise<TestClient> {
  // 管理者はメールの許可リストで決まる（services/admin-access.ts）。大文字で入れて、大文字・小文字を問わないことも確かめる。
  const clientEnv: Env = admin ? { ...testEnv, ADMIN_USER_EMAILS: `other@example.com, ${email.toUpperCase()}` } : testEnv;
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const token = await new SignJWT({ email })
    .setProtectedHeader({ alg: 'ES256' })
    .setSubject(coachId)
    .setIssuer(testEnv.SUPABASE_JWT_ISSUER)
    .setAudience(testEnv.SUPABASE_JWT_AUDIENCE)
    .setExpirationTime('1h')
    .sign(privateKey);
  const auth = createAuthMiddleware(async (currentEnv, rawToken) => {
    const result = await jwtVerify(rawToken, publicKey, {
      issuer: currentEnv.SUPABASE_JWT_ISSUER,
      audience: currentEnv.SUPABASE_JWT_AUDIENCE,
    });
    return result.payload;
  });
  return { api: createApi(auth, { drive: driveDisabled, ...options }), token, coachId, email, env: clientEnv };
}

/** executionContext は waitUntil で応答の後まで続く処理を確かめるときに渡す（cloudflare:test の createExecutionContext）。 */
export function request(client: TestClient, path: string, init: RequestInit = {}, executionContext?: ExecutionContext) {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${client.token}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  return client.api.fetch(new Request(`https://example.com/api${path}`, { ...init, headers }), client.env, executionContext);
}

export async function onboard(client: TestClient, displayName = 'テストコーチ') {
  const response = await request(client, '/me', {
    method: 'PUT',
    body: JSON.stringify({ displayName }),
  });
  expect(response.status).toBe(200);
}

export async function createChild(client: TestClient, name: string, memberNumber = 'CR12345') {
  const response = await request(client, '/children', {
    method: 'POST',
    body: JSON.stringify({
      name,
      honorific: 'chan',
      gradeCode: 'k2',
      joinedMonth: '2026-09',
      memberNumber,
    }),
  });
  expect(response.status).toBe(201);
  return childResponseSchema.parse(await response.json()).child;
}

/** 3種目と困りごとを埋めて完了させ、レポートのある回を作る。 */
export async function createCompletedAssessment(client: TestClient, childId: string) {
  const createResponse = await request(client, `/children/${childId}/assessments`, {
    method: 'POST',
    body: JSON.stringify({ unlockExt: false }),
  });
  const created = assessmentCreateResponseSchema.parse(await createResponse.json()).assessment;
  const patchResponse = await request(client, `/assessments/${created.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: {
        lv: { post: 3, eyeh: 4, hand: 5 },
        observations: {},
        troubles: ['よく物にぶつかる・つまずく'],
      },
      updatedAt: created.updatedAt,
    }),
  });
  const saved = assessmentResponseSchema.parse(await patchResponse.json()).assessment;
  const completeResponse = await request(client, `/assessments/${created.id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ updatedAt: saved.updatedAt }),
  });
  expect(completeResponse.status).toBe(200);
  return created;
}
