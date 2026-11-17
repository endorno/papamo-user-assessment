import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import {
  applySurveyAnswers,
  COPM_MAX,
  COPM_RECORD_MAX,
  hasSurveyAnswers,
  parseSurveyRow,
  SURVEY_COPY_RANGE,
  surveyGoalTexts,
  surveyReplacedFields,
  type AssessmentData,
  type SurveyAnswers,
  type SurveyReplacedField,
  type SurveyResponse,
} from '@papamo/shared';
import styles from '../styles/page.module.css';

const REPLACED_LABELS: Record<SurveyReplacedField, string> = {
  troubles: 'お困りごと',
};

// 回答が無かった欄は今の入力のまま残すことを、空欄ではなく言葉で示す。
const NO_ANSWER = '回答なし（今の入力のまま）';

function listOrNoAnswer(values: readonly string[]) {
  return values.length ? values.join('、') : NO_ANSWER;
}

// 取り込み漏れ。取り込む内容の末尾にまとめて示し、必要ならコーチが取り込んだあとで手で入れ替える。
function skippedLines({ skipped }: SurveyResponse, goalsNotAdded: readonly string[]): string[] {
  return [
    ...(skipped.troubles.length ? [`選択肢に無いお困りごと：${skipped.troubles.join('、')}`] : []),
    ...(skipped.wants.length ? [`選択肢に無いできるようになりたいこと：${skipped.wants.join('、')}`] : []),
    ...(skipped.overLimit.length
      ? [`目標の上限（${COPM_RECORD_MAX}つ）を超えたできるようになりたいこと：${skipped.overLimit.join('、')}（必要なら取り込んだあとで入れ替えてください）`]
      : []),
    ...(goalsNotAdded.length
      ? [`目標欄に空きがなく入らないできるようになりたいこと：${goalsNotAdded.join('、')}（必要なら取り込んだあとで入れ替えてください）`]
      : []),
  ];
}

export function SurveyImportDialog({
  open,
  data,
  destination,
  onCancel,
  onImport,
}: {
  open: boolean;
  /** いまの入力。取り込みで置き換わる欄を知らせるのに使う。 */
  data: AssessmentData;
  /** 取り込み先（例「ゆいちゃんの第1回アセスメント」）。コピーした行のお子さまと取り違えていないかを確かめてもらう。 */
  destination: string;
  onCancel: () => void;
  onImport: (answers: SurveyAnswers) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [pastedText, setPastedText] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setPastedText('');
      dialog.showModal();
      textareaRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // 貼り付けた時点で読み取り、取り込む前に中身を見せる。
  const result = pastedText.trim() ? parseSurveyRow(pastedText) : null;
  const response = result?.ok ? result : null;
  const importable = response && hasSurveyAnswers(response.answers) ? response.answers : null;
  const replaced = importable ? surveyReplacedFields(data, importable) : [];
  const applied = importable ? applySurveyAnswers(data, importable) : null;
  const skipped = response ? skippedLines(response, applied?.goalsNotAdded ?? []) : [];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (importable) onImport(importable);
  }

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.confirmDialog} ${styles.importDialog}`}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onCancel();
      }}
    >
      <form onSubmit={submit}>
        <h2 id={titleId}>事前アンケートから取り込む</h2>
        <p id={descriptionId}>
          回答のスプレッドシートで、お子さまの行の{SURVEY_COPY_RANGE}を選んでコピーし、下の欄に貼り付けてください。
        </p>
        <div className={styles.formField}>
          <label htmlFor="survey-paste">コピーした回答のセル</label>
          <textarea
            id="survey-paste"
            ref={textareaRef}
            className={styles.importTextarea}
            value={pastedText}
            onChange={(event) => setPastedText(event.target.value)}
            rows={3}
            placeholder="ここに貼り付け（Ctrl+V）"
          />
        </div>
        {result && !result.ok ? <p className={styles.formError} role="alert">{result.error}</p> : null}
        {response ? (
          <section className={styles.importPreview} aria-label="取り込む内容">
            {/* 名前の列はコピーしない（個人情報のため）ので、取り込み先だけを示す。 */}
            <dl className={styles.importFields}>
              <div>
                <dt>取り込み先</dt>
                <dd>{destination}</dd>
              </div>
            </dl>
            {importable ? (
              <dl className={styles.importFields}>
                <div><dt>お困りごと</dt><dd>{listOrNoAnswer(importable.troubles)}</dd></div>
                {/* できるようになりたいこと（仮の文言に直したもの）は、目標の空き行に足す。 */}
                <div>
                  <dt>目標に追加</dt>
                  <dd>
                    {listOrNoAnswer(surveyGoalTexts(importable))}
                    {applied?.goalsNotNext.length ? (
                      <small>
                        次の3か月の目標は{COPM_MAX}つまでのため、{applied.goalsNotNext.join('、')}は選ばずに入れます。取り込んだあとで選び直してください。
                      </small>
                    ) : null}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className={styles.importWarning}>この行には取り込める回答がありません。</p>
            )}
            {replaced.length ? (
              <p className={styles.importWarning}>
                いま入力されている{replaced.map((field) => REPLACED_LABELS[field]).join('・')}は、この回答で置き換わります。
              </p>
            ) : null}
            {skipped.length ? (
              <div className={styles.importSkipped}>
                <strong>取り込まない回答</strong>
                <ul>{skipped.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            ) : null}
          </section>
        ) : null}
        <div className={styles.confirmActions}>
          <button className={styles.secondaryButton} type="button" onClick={onCancel}>キャンセル</button>
          <button className={styles.primaryButton} type="submit" disabled={!importable}>この内容で取り込む</button>
        </div>
      </form>
    </dialog>
  );
}
