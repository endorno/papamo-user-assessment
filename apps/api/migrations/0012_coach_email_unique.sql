-- 同じメールアドレスのコーチを2人にしない（大文字・小文字を問わない。AGENTS.md §2.1）。
-- 重なった行があると失敗する。先に重なりをまとめる（docs/coach-offboarding.md「アカウントを作り直したとき」）。
CREATE UNIQUE INDEX `coaches_email_unique` ON `coaches` (lower("email"));
