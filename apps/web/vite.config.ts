import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const SUPABASE_URLS = {
  staging: 'https://rqrtabsygnlhgjlevqah.supabase.co',
  production: 'https://jcdmiynddgaunozwandd.supabase.co',
} as const;
const TARGET_LABELS = { staging: 'ステージング', production: '本番' } as const;

type DeployTarget = keyof typeof SUPABASE_URLS;

// 手元の `pnpm -r build` も production モードだが、ローカルの Supabase で組む（wrangler dev 用）ので確かめない。
// 本番の Supabase で組むのは Workers Builds（WORKERS_CI=1）だけ。
function deployTargetOf(mode: string): DeployTarget | null {
  if (mode === 'staging') return 'staging';
  if (mode === 'production' && process.env.WORKERS_CI === '1') return 'production';
  return null;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const target = deployTargetOf(mode);

  if (target) {
    const label = TARGET_LABELS[target];
    if (env.VITE_SUPABASE_URL !== SUPABASE_URLS[target]) {
      throw new Error(
        `VITE_SUPABASE_URL は${label}用 Supabase (${SUPABASE_URLS[target]}) を指定してください。`,
      );
    }
    if (!env.VITE_SUPABASE_ANON_KEY?.startsWith('sb_publishable_')) {
      throw new Error(
        `VITE_SUPABASE_ANON_KEY は${label}用の sb_publishable_ キーを指定してください。`,
      );
    }
  }

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': 'http://127.0.0.1:8787',
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test-setup.ts'],
    },
  };
});
