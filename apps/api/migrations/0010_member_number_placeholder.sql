-- 仮の会員番号を CR00000 にし、既存のお子さまの番号をそろえる（AGENTS.md §2.2）。
-- 会員番号は「CR」＋半角数字で、桁数は決めない（ChoiceReserve の仕様が分からないため。2026-12-20 PdM 確認）。
-- 2026-12-15 に「CR」＋5桁以外をすべて仮の番号に戻す内容で作ったが、本番に当てる前に書き換えた
-- （本番には数字だけの4〜9桁の番号があり、消さずに残すため）。旧版を当てた staging・ローカルでもう一度流れても、
-- 旧版の後の番号は「CR」＋数字か仮の番号だけなので、そのまま残る。
-- 「CR」＋数字の決まりは DB では守らない（将来、内製の基盤システムのIDに切り替えるときにマイグレーションが要らないよう、
-- 接頭辞と文字・桁数の上限は shared の domain/member-number.ts と API の検証に置く）。トリガー（0009）は英大文字と数字の確認のまま。
--
-- SQLite は列の既定値を変えられない。drizzle-kit が作る表の作り直し（DROP TABLE children）は、
-- 外部キーの連鎖削除（child_coaches など）とトリガーの消失を招くため使わず、列を入れ替える。
-- 列の順は変わるが、アプリは列名で読み書きするので影響しない。
DROP TRIGGER `children_member_number_format_insert`;
--> statement-breakpoint
DROP TRIGGER `children_member_number_format_update`;
--> statement-breakpoint
ALTER TABLE `children` RENAME COLUMN `member_number` TO `member_number_before_placeholder`;
--> statement-breakpoint
ALTER TABLE `children` ADD `member_number` text DEFAULT 'CR00000' NOT NULL;
--> statement-breakpoint
-- 以前の仮の番号（CR00000000）は新しい仮の番号に、「CR」＋半角数字だけ（1〜20桁）はそのまま、
-- それ以外（英字を含むものなど）は仮の番号にする。Drive のフォルダ名は、次にフォルダをそろえたときに合わせる。
UPDATE `children` SET `member_number` = CASE
  WHEN `member_number_before_placeholder` = 'CR00000000' THEN 'CR00000'
  WHEN `member_number_before_placeholder` GLOB 'CR[0-9]*'
    AND substr(`member_number_before_placeholder`, 3) NOT GLOB '*[^0-9]*'
    AND length(`member_number_before_placeholder`) <= 22 THEN `member_number_before_placeholder`
  ELSE 'CR00000'
END;
--> statement-breakpoint
ALTER TABLE `children` DROP COLUMN `member_number_before_placeholder`;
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
