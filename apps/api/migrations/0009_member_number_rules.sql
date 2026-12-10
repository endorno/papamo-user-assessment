-- 会員番号は英大文字と数字だけ（ファイル名・フォルダ名の先頭に使い、一部一致で探すため）。
-- 列の CHECK は Drizzle のスキーマで書けないため、トリガーで守る。
-- 「CR」で始まることはアプリ（memberNumberSchema）で確かめる。将来、内製の基盤システムのIDに切り替えるときに
-- 接頭辞だけが変わってもマイグレーションが要らないよう、ここでは接頭辞を見ない。
CREATE TRIGGER `children_member_number_format_insert`
BEFORE INSERT ON `children`
FOR EACH ROW
WHEN length(NEW.`member_number`) NOT BETWEEN 1 AND 32 OR NEW.`member_number` GLOB '*[^0-9A-Z]*'
BEGIN
  SELECT RAISE(ABORT, 'invalid member number');
END;
--> statement-breakpoint
CREATE TRIGGER `children_member_number_format_update`
BEFORE UPDATE OF `member_number` ON `children`
FOR EACH ROW
WHEN length(NEW.`member_number`) NOT BETWEEN 1 AND 32 OR NEW.`member_number` GLOB '*[^0-9A-Z]*'
BEGIN
  SELECT RAISE(ABORT, 'invalid member number');
END;
--> statement-breakpoint
-- Googleドライブのお子さまのフォルダ名を「{会員番号}_{名前}{敬称}」に変えたため、これまでのフォルダは名前を変えずに残し、
-- 次の保存から新しいフォルダを作る（AGENTS.md §2.5）。保存済みのPDFへのリンク（reports の列）は残すので、
-- 過去のレポートの画面からは元のフォルダのPDFを開ける。
UPDATE `children` SET `drive_folder_id` = NULL;
