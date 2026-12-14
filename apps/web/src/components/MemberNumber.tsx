import { useState } from 'react';
import {
  digitsOfMemberNumberInput,
  MEMBER_NUMBER_BODY_LENGTH,
  MEMBER_NUMBER_BODY_PLACEHOLDER,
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
 * 会員番号の入力欄。接頭辞（CR）は欄の外に固定で見せ、続きの半角数字5桁だけを入力させる。
 * 数字以外の文字は入らず（全角数字は半角にそろえ、「CR」ごと貼り付けても二重にしない）、6桁目は入れない。
 * 入力を黙って切り捨てると打ち間違いに気づけないため、入れなかったときはその理由を欄の下に出す。
 * 日本語入力の変換中は値を書き換えず、確定したときにそろえる。
 */
export function MemberNumberInput({
  id,
  value,
  onChange,
  invalid = false,
}: {
  id: string;
  /** 接頭辞の続きの部分（半角数字）。 */
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  const hintId = `${id}-hint`;
  const noticeId = `${id}-notice`;
  const [notice, setNotice] = useState<string | null>(null);

  function accept(raw: string) {
    const digits = digitsOfMemberNumberInput(raw);
    if (digits.length > MEMBER_NUMBER_BODY_LENGTH) {
      setNotice(`会員番号は${MEMBER_NUMBER_BODY_LENGTH}桁です。${MEMBER_NUMBER_BODY_LENGTH}桁より長い入力は受け付けていません。`);
      return;
    }
    setNotice(digits === normalizeMemberNumberBody(raw) || raw === '' ? null : '数字以外は入力できません。半角数字だけを入力してください。');
    onChange(digits);
  }

  return (
    <>
      <div className={styles.memberNumberInput}>
        <span className={styles.memberNumberPrefix} aria-hidden="true">{MEMBER_NUMBER_PREFIX}</span>
        <input
          id={id}
          value={value}
          onChange={(event) => {
            // 変換中の文字は触らず、確定（compositionend）か欄を離れたときにそろえる。
            if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) onChange(event.target.value);
            else accept(event.target.value);
          }}
          onCompositionEnd={(event) => accept(event.currentTarget.value)}
          onBlur={(event) => {
            accept(event.target.value);
            setNotice(null);
          }}
          // 初期値の「00000」はそのまま上書きできるよう、入ったときに全選択する。
          onFocus={(event) => event.target.select()}
          // 桁数の確認は保存前に自分の文言で行う（ブラウザ標準の形式エラーは何を直すかが伝わりにくい）。
          inputMode="numeric"
          placeholder={'0'.repeat(MEMBER_NUMBER_BODY_LENGTH)}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={notice ? `${hintId} ${noticeId}` : hintId}
          aria-invalid={invalid || undefined}
          required
        />
      </div>
      <small id={hintId} className={styles.memberNumberHint}>
        予約システム（ChoiceReserve）の会員番号です。「{MEMBER_NUMBER_PREFIX}」に続く半角数字{MEMBER_NUMBER_BODY_LENGTH}桁を入力してください（例：{MEMBER_NUMBER_PREFIX}12345）。
        わからないときは「{MEMBER_NUMBER_BODY_PLACEHOLDER}」のままにして、あとから直せます。兄弟で同じ番号でもかまいません。
      </small>
      {notice ? <small id={noticeId} className={styles.memberNumberNotice} role="status">{notice}</small> : null}
    </>
  );
}
