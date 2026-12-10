import {
  MEMBER_NUMBER_BODY_MAX_LENGTH,
  MEMBER_NUMBER_PLACEHOLDER,
  MEMBER_NUMBER_PREFIX,
  normalizeMemberNumberBody,
} from '@papamo/shared';

import styles from './ui.module.css';

/**
 * 会員番号。同じお名前のお子さまを見分けられるよう、名前の横に常に出す（兄弟は同じ番号のことがある）。
 * 会員番号を入れる前に登録したお子さまの仮の番号は、直してもらえるよう印を付ける。
 */
export function ChildMemberNumber({ memberNumber, className }: { memberNumber: string; className?: string | undefined }) {
  const placeholder = memberNumber === MEMBER_NUMBER_PLACEHOLDER;
  return (
    <span
      className={[styles.memberNumber, className].filter(Boolean).join(' ')}
      title={placeholder ? '仮の会員番号です。「登録・共有」タブの登録情報から直してください。' : undefined}
    >
      <span className={styles.memberNumberLabel}>会員番号 </span>
      {memberNumber}
      {placeholder ? <span className={styles.memberNumberPlaceholder}>（仮）</span> : null}
    </span>
  );
}

/**
 * 会員番号の入力欄。接頭辞（CR）は欄の外に固定で見せ、続きの英数字だけを入力させる。
 * 欄を離れたときに全角・小文字をそろえ、「CR」ごと貼り付けたときは二重にならないよう落とす。
 */
export function MemberNumberInput({
  id,
  value,
  onChange,
  invalid = false,
}: {
  id: string;
  /** 接頭辞の続きの部分（入力中のそのままの値）。 */
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  const hintId = `${id}-hint`;
  return (
    <>
      <div className={styles.memberNumberInput}>
        <span className={styles.memberNumberPrefix} aria-hidden="true">{MEMBER_NUMBER_PREFIX}</span>
        <input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => onChange(normalizeMemberNumberBody(event.target.value))}
          // 「CR」ごと貼り付けても切れないよう、接頭辞の分まで受け付ける。
          maxLength={MEMBER_NUMBER_PREFIX.length + MEMBER_NUMBER_BODY_MAX_LENGTH}
          placeholder="12345678"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-describedby={hintId}
          aria-invalid={invalid || undefined}
          required
        />
      </div>
      <small id={hintId} className={styles.memberNumberHint}>
        予約システム（ChoiceReserve）の会員番号です。「{MEMBER_NUMBER_PREFIX}」に続く英数字を入力してください。兄弟で同じ番号でもかまいません。
      </small>
    </>
  );
}
