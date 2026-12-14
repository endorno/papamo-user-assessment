-- 会員番号は「CR」＋半角数字5桁と判明した（AGENTS.md §2.2）。仮の番号を CR00000 にし、既存のお子さまの番号を切り替える。
-- 5桁の決まりは DB では守らない（将来、内製の基盤システムのIDに切り替えるときにマイグレーションが要らないよう、
-- 接頭辞と桁数は shared の domain/member-number.ts と API の検証に置く）。トリガー（0009）は英大文字と数字の確認のまま。
--
-- SQLite は列の既定値を変えられない。drizzle-kit が作る表の作り直し（DROP TABLE children）は、
-- 外部キーの連鎖削除（child_coaches など）とトリガーの消失を招くため使わず、列を入れ替える。
-- 列の順は変わるが、アプリは列名で読み書きするので影響しない。
DROP TRIGGER `children_member_number_format_insert`;
--> statement-breakpoint
DROP TRIGGER `children_member_number_format_update`;
--> statement-breakpoint
ALTER TABLE `children` RENAME COLUMN `member_number` TO `member_number_before_five_digits`;
--> statement-breakpoint
ALTER TABLE `children` ADD `member_number` text DEFAULT 'CR00000' NOT NULL;
--> statement-breakpoint
-- 「CR」＋半角数字5桁ならそのまま、それ以外（仮の CR00000000 と、8桁と思って入れた番号）は仮の CR00000 にする。
UPDATE `children` SET `member_number` = CASE
  WHEN `member_number_before_five_digits` GLOB 'CR[0-9][0-9][0-9][0-9][0-9]' THEN `member_number_before_five_digits`
  ELSE 'CR00000'
END;
--> statement-breakpoint
ALTER TABLE `children` DROP COLUMN `member_number_before_five_digits`;
--> statement-breakpoint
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
