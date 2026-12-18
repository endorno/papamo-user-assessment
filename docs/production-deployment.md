# 本番環境のセットアップとデプロイ

公開 URL は `https://user-assessment.heyasupo-lab.com` です。**`main` に push すると Cloudflare Workers Builds が本番へ自動でデプロイします**。本番のコードは常に `main` と一致させ、手元から本番へ `wrangler deploy` はしません。

| 項目 | 値 |
| --- | --- |
| Worker | `papamo-user-assessment` |
| D1 | `papamo-user-assessment-production`（APAC） |
| Supabase | lesson-admin 本番 `https://jcdmiynddgaunozwandd.supabase.co` |
| Custom Domain | `user-assessment.heyasupo-lab.com`（`workers.dev`・Preview URL は無効） |
| Drive の保存先 | 本番専用のフォルダ（`wrangler.toml` の `[vars]` の `DRIVE_ROOT_FOLDER_ID`。staging は別のフォルダ。2026-12-11） |

ブランチの使い分けは AGENTS.md §11。staging は任意のブランチ（基本は `develop`）から `pnpm run deploy:staging` で出します（`docs/staging-deployment.md`）。

## 通常のリリース

1. `develop` で staging に出して確かめる
2. マイグレーション（`apps/api/migrations` の追加）を含むなら、**先に**本番 D1 へ適用する

   ```bash
   pnpm db:migrate:production
   ```

   Workers Builds の自動発行トークンには D1 の権限が無いため、デプロイの中では適用しません。公式リリース後のマイグレーションは追記だけにするので、DB が先に進んでいても動いているコードは壊れません（AGENTS.md §4.1）。
3. `main` に入れて push する。Workers Builds がビルドしてデプロイします（数分）
4. デプロイ後の確認（下記）

ビルドの結果は Cloudflare ダッシュボードの Worker `papamo-user-assessment` → Deployments で見られます。失敗したときは本番は前の版のまま動き続けます。

### 戻すとき

Deployments から前の版を選んで Rollback するか、`main` で revert して push します。マイグレーションは戻らないので、戻す版が今の DB で動くことを確かめてください。

## 初回だけ行う設定

### 1. Workers Builds（Git 連携。2026-12-04 設定済み）

Cloudflare ダッシュボード → Workers & Pages → `papamo-user-assessment` → Settings → Build で、GitHub の `endorno/papamo-user-assessment` を接続し、次のとおり設定します。

| 項目 | 値 |
| --- | --- |
| Production branch | `main` |
| Builds for non-production branches | 無効 |
| Build command | `pnpm install --frozen-lockfile && pnpm -r build` |
| Deploy command | `pnpm --filter @papamo/api exec wrangler deploy` |
| Root directory | `/`（リポジトリルート） |
| API token | 自動発行のもので可 |

Build variables and secrets に、Web が使う本番の Supabase の値を入れます（lesson-admin の `.env.production.local` の同名の値）。

| 名前 | 値 |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://jcdmiynddgaunozwandd.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | `sb_publishable_` で始まる公開キー |

この2つが無いか違う値だと、`apps/web/vite.config.ts` の確認でビルドが止まります（Workers Builds が付ける `WORKERS_CI=1` のときだけ確かめるので、手元の `pnpm -r build` には影響しません）。Node はリポジトリ直下の `.node-version` の版、pnpm は `package.json` の `packageManager` の版が使われます。ダッシュボードの Build variables に `NODE_VERSION` は入れません（`.node-version` と両方あるときにどちらが効くかが公式ドキュメントに無いため）。`.node-version` を変えたら、`main` へ入れた後の最初のビルドのログで Node の版を確かめてください。

### 2. Supabase Auth と Google OAuth の URL 設定

lesson-admin の本番 Supabase で Authentication → URL Configuration を開き、Redirect URLs に次を足します。

- `https://user-assessment.heyasupo-lab.com`

本番 Supabase の Google プロバイダーに設定している Web OAuth クライアントを Google Auth Platform で開き、次を確かめます。

- 承認済みの JavaScript 生成元に `https://user-assessment.heyasupo-lab.com` を足す
- 承認済みのリダイレクト URI に `https://jcdmiynddgaunozwandd.supabase.co/auth/v1/callback` がある

本番 Supabase の JWT Signing Key は ES256 であることを確認済みです（2026-12-04）。

```bash
curl -fsS https://jcdmiynddgaunozwandd.supabase.co/auth/v1/.well-known/jwks.json
```

### 3. D1

本番 D1 は作成済みです（2026-12-04）。作り直すことはありません。公式リリース後は `db:rebuild:*`・`db:seed:*` の対象に本番は含まれません。

### 4. Googleドライブへのレポート保存

サービスアカウントの鍵を本番の Secret に入れます（`docs/google-drive.md`）。

```bash
pnpm --filter @papamo/api exec wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY --env="" < ~/Downloads/<ダウンロードした鍵>.json
```

## デプロイ後の確認

```bash
curl -fsS https://user-assessment.heyasupo-lab.com/api/health
# 検索結果に出さない印（x-robots-tag: noindex, nofollow）が付いているか
curl -sSI https://user-assessment.heyasupo-lab.com/ | grep -i x-robots-tag
```

ブラウザでは次を確認します。

1. lesson-admin 本番に登録された Google アカウントでログインできる
2. 初回ログイン後に表示名登録へ進める
3. 子どもの登録、アセスメント保存、レポート表示、Drive への保存が動作する
4. 開発用パネル（大量データ生成）が出ない

## 以前の構成（v0）について

このドメインと Worker には、2026-08 に作った前身のプロトタイプ（`papamo-user-assessment-v0`）が載っていました。v0 は Google ログインを作る前の暫定の認証として Cloudflare Access（One-time PIN・メールの許可リスト）を使い、Claude・GPT を AI Gateway `papamo-assessment` 経由で呼んでいました。2026-12-04 にこのリポジトリへ置き換え、v0 用の Secret（`ANTHROPIC_API_KEY`・`OPENAI_API_KEY`・`CF_GATEWAY_TOKEN`・`CF_ACCESS_AUD`・`CF_ACCESS_TEAM_DOMAIN`）を Worker から消しました。Zero Trust → Access の `papamo-user-assessment` のアプリも同日に外しました。AI Gateway `papamo-assessment` も不要です。本ツールに Access はかけません（認証は Google ログインだけ。AGENTS.md §2.1）。
