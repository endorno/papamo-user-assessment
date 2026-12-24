import { useState, type FormEvent } from 'react';

import {
  GRADE_CHOICES,
  isValidMemberNumberBody,
  MEMBER_NUMBER_FORMAT_MESSAGE,
  memberNumberBody,
  memberNumberFromBody,
  normalizeMemberNumberBody,
  type ChildDetail,
  type ChildPatchRequest,
  type Gender,
  type GradeChoice,
  type Honorific,
} from '@papamo/shared';
import { MemberNumberInput } from './MemberNumber';
import { MonthSelect } from './MonthSelect';
import styles from '../styles/page.module.css';

type ChildProfile = Pick<ChildDetail, 'name' | 'memberNumber' | 'honorific' | 'gender' | 'gradeCode' | 'grade' | 'joinedMonth'>;

interface ChildFormState {
  name: string;
  /** 会員番号の接頭辞（CR）の続き。入力中のそのままの値。 */
  memberNumberBody: string;
  honorific: Honorific;
  gender: Gender;
  /** いまの学年（高校卒業以上を含む）。 */
  gradeCode: GradeChoice;
  joinedMonth: string;
}

function formFromChild(child: ChildProfile): ChildFormState {
  const currentGrade = GRADE_CHOICES.find(({ code }) => code === child.grade.code)?.code;
  return {
    name: child.name,
    memberNumberBody: memberNumberBody(child.memberNumber),
    honorific: child.honorific,
    gender: child.gender,
    gradeCode: currentGrade ?? child.gradeCode,
    joinedMonth: child.joinedMonth,
  };
}

interface ChildProfileFormProps {
  child: ChildProfile;
  busy: boolean;
  /** 保存できなかった理由。ページの別の場所に出すときは渡さない。 */
  error?: string | null;
  /** 入力に誤りがあって保存しなかったとき。 */
  onInvalid: (message: string) => void;
  onSave: (values: ChildPatchRequest) => void;
  onCancel: () => void;
}

/** 登録情報の編集欄。子どもページと管理画面のお子さまの詳細で共通。編集を始めたときに描き、開いた時点の値から直す。 */
export function ChildProfileForm({ child, busy, error = null, onInvalid, onSave, onCancel }: ChildProfileFormProps) {
  const [form, setForm] = useState(() => formFromChild(child));
  const change = (values: Partial<ChildFormState>) => setForm((current) => ({ ...current, ...values }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim()) {
      onInvalid('お名前を入力してください。');
      return;
    }
    if (!isValidMemberNumberBody(normalizeMemberNumberBody(form.memberNumberBody))) {
      onInvalid(MEMBER_NUMBER_FORMAT_MESSAGE);
      return;
    }
    onSave({
      name: form.name.trim(),
      memberNumber: memberNumberFromBody(form.memberNumberBody),
      honorific: form.honorific,
      gender: form.gender,
      joinedMonth: form.joinedMonth,
      // 学年は欄を変えたときだけ送る。登録時の学年（child.gradeCode）と比べると、進級した後に
      // 登録時と同じ学年へ戻す修正（4月に年中になった子を年少に戻すなど）が送られないため、表示中の学年と比べる。
      ...(form.gradeCode === formFromChild(child).gradeCode ? {} : { gradeCode: form.gradeCode }),
    });
  }

  return (
    <form className={styles.childProfileForm} onSubmit={submit}>
      <div className={styles.nameFields}>
        <div className={styles.formField}>
          <label htmlFor="profile-child-name">お名前（下の名前）</label>
          <input id="profile-child-name" value={form.name} maxLength={30} required onChange={(event) => change({ name: event.target.value })} />
        </div>
        <div className={styles.formField}>
          <label htmlFor="profile-child-honorific">敬称</label>
          <select id="profile-child-honorific" value={form.honorific} onChange={(event) => change({ honorific: event.target.value as Honorific })}>
            <option value="kun">くん</option><option value="chan">ちゃん</option><option value="san">さん</option>
          </select>
        </div>
      </div>
      <div className={styles.formField}>
        <label htmlFor="profile-child-member-number">会員番号</label>
        <MemberNumberInput id="profile-child-member-number" value={form.memberNumberBody} onChange={(value) => change({ memberNumberBody: value })} />
      </div>
      <div className={styles.formField}>
        <label htmlFor="profile-child-gender">性別</label>
        <select id="profile-child-gender" value={form.gender} onChange={(event) => change({ gender: event.target.value as Gender })}>
          <option value="boy">男の子</option><option value="girl">女の子</option><option value="unspecified">選ばない</option>
        </select>
        <small>敬称とは連動しません。呼び方は敬称で選んでください。</small>
      </div>
      <div className={styles.formField}>
        <label htmlFor="profile-child-grade">現在の学年</label>
        <select id="profile-child-grade" value={form.gradeCode} onChange={(event) => change({ gradeCode: event.target.value as GradeChoice })}>
          {GRADE_CHOICES.map((grade) => <option key={grade.code} value={grade.code}>{grade.name}（{grade.ageHint}）</option>)}
        </select>
        <small>修正した学年を現在年度の基準として、次の4月から自動で進級します。</small>
      </div>
      <div className={styles.formField}>
        <label htmlFor="profile-child-joined">入会月</label>
        <MonthSelect id="profile-child-joined" label="入会月" value={form.joinedMonth} onChange={(joinedMonth) => change({ joinedMonth })} />
      </div>
      {error ? <p className={styles.formError} role="alert">{error}</p> : null}
      <div className={styles.inlineActions}>
        <button className={styles.primaryButton} type="submit" disabled={busy}>保存</button>
        <button className={styles.secondaryButton} type="button" disabled={busy} onClick={onCancel}>キャンセル</button>
      </div>
    </form>
  );
}
