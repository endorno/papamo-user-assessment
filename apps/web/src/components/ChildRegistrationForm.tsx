import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';

import {
  GRADE_CHOICES,
  isValidMemberNumberBody,
  MEMBER_NUMBER_BODY_PLACEHOLDER,
  MEMBER_NUMBER_FORMAT_MESSAGE,
  memberNumberFromBody,
  monthOfDate,
  normalizeMemberNumberBody,
  todayInJst,
  type ChildCreateRequest,
  type Gender,
  type GradeChoice,
  type Honorific,
} from '@papamo/shared';
import { MemberNumberInput } from './MemberNumber';
import { MonthSelect } from './MonthSelect';
import styles from '../styles/page.module.css';

interface ChildRegistrationFormProps {
  /** 見出しの id。フォームの名前に使う。 */
  titleId: string;
  /** 登録の処理。失敗は例外にすると、メッセージをフォームに出す。 */
  onSubmit: (values: ChildCreateRequest) => Promise<void>;
  cancelTo: string;
  /**
   * 登録のしかた（コーチ・管理者）ごとに足す入力欄。この共通のフォームには条件分岐を持たせず、足したいページが渡す。
   * 足した欄が埋まっていないときは `extraReady` を false にして、登録を止める。
   */
  extraFields?: ReactNode;
  extraReady?: boolean;
}

/** お子さまの登録欄。コーチの登録（`NewChildPage`）と管理者の登録（`AdminNewChildPage`）で共通。 */
export function ChildRegistrationForm({ titleId, onSubmit, cancelTo, extraFields, extraReady = true }: ChildRegistrationFormProps) {
  const [name, setName] = useState('');
  // 他の台帳と突き合わせるため必須。接頭辞（CR）の続きの半角数字だけを持つ（桁数は決めない）。わからないときは仮の 00000 のまま登録できる。
  const [memberNumberBody, setMemberNumberBody] = useState(MEMBER_NUMBER_BODY_PLACEHOLDER);
  const [memberNumberInvalid, setMemberNumberInvalid] = useState(false);
  const [honorific, setHonorific] = useState<Honorific>('chan');
  const [gender, setGender] = useState<Gender>('unspecified');
  // 学年はレポートに出て、4/1 に自動で進級する起点にもなるため、既定値は置かずに必ず選ばせる。
  const [gradeCode, setGradeCode] = useState<GradeChoice | ''>('');
  const [joinedMonth, setJoinedMonth] = useState(() => monthOfDate(todayInJst()));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!gradeCode || !extraReady) return;
    if (!isValidMemberNumberBody(normalizeMemberNumberBody(memberNumberBody))) {
      setMemberNumberInvalid(true);
      setError(MEMBER_NUMBER_FORMAT_MESSAGE);
      return;
    }

    setSubmitting(true);
    setMemberNumberInvalid(false);
    setError(null);
    try {
      await onSubmit({ name, memberNumber: memberNumberFromBody(memberNumberBody), honorific, gender, gradeCode, joinedMonth });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '登録に失敗しました。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className={`${styles.panel} ${styles.formPanel}`} aria-labelledby={titleId} onSubmit={handleSubmit}>
      {extraFields}
      <div className={styles.nameFields}>
        <div className={styles.formField}>
          <label htmlFor="child-name">お名前（下の名前）</label>
          <input id="child-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={30} autoComplete="off" />
        </div>
        <div className={styles.formField}>
          <label htmlFor="child-honorific">敬称</label>
          <select id="child-honorific" value={honorific} onChange={(event) => setHonorific(event.target.value as typeof honorific)}>
            <option value="kun">くん</option>
            <option value="chan">ちゃん</option>
            <option value="san">さん</option>
          </select>
        </div>
      </div>
      <div className={styles.formField}>
        <label htmlFor="child-member-number">会員番号</label>
        <MemberNumberInput id="child-member-number" value={memberNumberBody} onChange={setMemberNumberBody} invalid={memberNumberInvalid} />
      </div>
      <div className={styles.formField}>
        <label htmlFor="child-gender">性別</label>
        <select id="child-gender" value={gender} onChange={(event) => setGender(event.target.value as typeof gender)}>
          <option value="boy">男の子</option>
          <option value="girl">女の子</option>
          <option value="unspecified">選ばない</option>
        </select>
        <small>敬称とは連動しません。呼び方は敬称で選んでください。</small>
      </div>
      <div className={styles.formField}>
        <label htmlFor="child-grade">現在の学年</label>
        <select id="child-grade" value={gradeCode} required onChange={(event) => setGradeCode(event.target.value as GradeChoice)}>
          <option value="">選んでください</option>
          {GRADE_CHOICES.map((grade) => <option key={grade.code} value={grade.code}>{grade.name}（{grade.ageHint}）</option>)}
        </select>
        <small>毎年4月1日に自動で進級します。お困りごとの設問は学年で切り替わります。</small>
      </div>
      <div className={styles.formField}>
        <label htmlFor="joined-month">入会月</label>
        <MonthSelect id="joined-month" label="入会月" value={joinedMonth} onChange={setJoinedMonth} />
      </div>
      {error ? <p className={styles.formError} role="alert">{error}</p> : null}
      <div className={styles.formActions}>
        <Link className={styles.secondaryButton} to={cancelTo}>キャンセル</Link>
        <button className={styles.primaryButton} type="submit" disabled={submitting || !gradeCode || !extraReady}>
          {submitting ? '登録中…' : 'この内容で登録する'}
        </button>
      </div>
    </form>
  );
}
