import { exerciseByKey, goalsByImportance, isNextCopmGoal, type ReportContent } from '@papamo/shared';

import styles from '../styles/page.module.css';
import { reportMultilineText } from '../utils/display';

// レポートの先頭に置くコーチ向けの紙面（コーチ用レポート v14。2026-10-19 の変更依頼）。
// 「方針とメニューの方向性」（目標ごとの優先する領域と、領域ごとのメニュー）と「観察された様子・つまずき方」の2枚。保護者向けPDFには入れない。

/** 子どもページからコーチ向けの紙面へ直接飛ぶためのアンカー。 */
export const COACH_MENU_ANCHOR = 'coach-menu';

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];

/** 目標の番号は、保護者向けの目標表（次の目標を先にした重要度順）の並びにそろえる。 */
function goalNumber(report: ReportContent, text: string) {
  const index = goalsByImportance(report.copm).findIndex((goal) => goal.text === text);
  return CIRCLED_NUMBERS[index] ?? '';
}

/** 目標ごとの優先する領域（M5）。次の3か月の目標ごとに、支えるブロック3つを段の低い順に出す。保護者向けには出さない。 */
export function GoalAreaTable({ report }: { report: ReportContent }) {
  const goals = goalsByImportance(report.copm).filter(isNextCopmGoal);
  if (!goals.length) {
    return <p className={styles.muted}>次の3か月の目標がありません。目標（COPM）を入力し、次の3か月の目標に選ぶと、ここに優先する領域が並びます。</p>;
  }
  return (
    <div className={styles.levelTableWrap}>
      <table className={`${styles.levelTable} ${styles.goalAreaTable}`}>
        <thead><tr><th>次の3か月の目標</th><th>優先する領域</th></tr></thead>
        <tbody>
          {goals.map((goal, index) => (
            <tr key={goal.id ?? index}>
              <td>{goalNumber(report, goal.text)}{goal.text}</td>
              <td>
                {goal.areas.length
                  ? <ol className={styles.goalAreas}>{goal.areas.map((area, areaIndex) => <li key={area}>{CIRCLED_NUMBERS[areaIndex]}{area}</li>)}</ol>
                  : <span className={styles.muted}>—（語彙表に当たる語がありません）</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 目標と課題から導き出した領域ごとのメニュー。PDFでは領域の間でページを分ける（data-page-split）。
 * 並べ方の説明は一覧の最後の領域と同じページに置く（data-page-keep-next）。
 */
export function AreaMenuPlan({ report }: { report: ReportContent }) {
  if (!report.coach.areaMenus.length) {
    return <p className={styles.muted}>目標の優先する領域も、アセスメント・お困りごとから挙がった課題もないため、領域ごとのメニューを出せません。</p>;
  }
  return (
    <>
      <ol className={styles.areaMenus} data-page-split data-page-keep-next>
        {report.coach.areaMenus.map((area, index) => (
          <li key={area.block}>
            <p className={styles.areaMenuTitle}>
              <span className={styles.areaMenuNumber}>{index + 1}</span>
              <strong>{area.block}</strong>
              <span>
                対応する目標：
                {area.goals.length
                  ? area.goals.map((goal) => `${goalNumber(report, goal)}${goal}`).join('／')
                  : 'なし（アセスメント・お困りごとから挙がった課題）'}
              </span>
            </p>
            {area.aim ? <p className={styles.areaMenuAim}>{area.aim}</p> : null}
            {area.menus.length ? (
              <ul>
                {area.menus.map((menu) => (
                  <li key={menu.name}>
                    <span>{menu.name}</span>
                    {menu.difficulty ? <span className={styles.menuTag} data-kind="difficulty">{menu.difficulty}</span> : null}
                    {menu.form ? <span className={styles.menuTag} data-kind={menu.form === '親子で' ? 'withParent' : 'alone'}>{menu.form}</span> : null}
                    {menu.equipment ? <span className={styles.menuTag} data-kind="equipment">{menu.equipment}</span> : null}
                    {menu.parentBurden ? <span className={styles.menuTag} data-kind="burden">親の負担:{menu.parentBurden}</span> : null}
                    {menu.category ? <small>{menu.category}</small> : null}
                  </li>
                ))}
              </ul>
            ) : <p className={styles.muted}>仮のメニュー表に、この領域に当てるメニューがありません。</p>}
          </li>
        ))}
      </ol>
      <p className={styles.coachNote}>目標から必要になる領域と、アセスメント・お困りごとから課題が見えている領域を、両方に当たるもの → 目標だけ → 課題だけの順に、それぞれ下の段から並べています。</p>
    </>
  );
}

/** 観察された様子・つまずき方。入力画面の「見えた動作」の選択と自由記入を、記録のある種目だけ出す。 */
export function ObservationNotes({ report }: { report: ReportContent }) {
  const notes = report.coach.exerciseNotes;
  if (!notes.length) {
    return <p className={styles.muted}>見えた動作のチェックも自由記入もありません。次回に向けて、崩れ方を1行でも残してください。</p>;
  }
  return (
    <div className={styles.observationCards} data-page-split>
      {notes.map((note) => {
        // 種目名と上限はレポートに保存した値を使う（マスタを変えたあとも、同じ紙面のほかの欄と食い違わないように）。
        // マスタは保存の無い古いレポートの名前にだけ使う。
        const exercise = exerciseByKey(note.key);
        const level = report.levels.find((candidate) => candidate.key === note.key);
        const name = level?.name ?? exercise.name;
        const clinicalName = level?.clinicalName ?? exercise.clinicalName;
        const maxLv = level?.maxLv ?? exercise.maxLevel;
        return (
          <section key={note.key} aria-label={name}>
            <p className={styles.observationTitle}><strong>{name}（{clinicalName}）</strong>／Lv{note.lv}/{maxLv}</p>
            {note.observations.length ? <ul>{note.observations.map((observation) => <li key={observation}>{observation}</li>)}</ul> : null}
            {note.note ? <p className={styles.observationFree}><span>自由記入</span><span className={styles.multilineText}>{reportMultilineText(note.note)}</span></p> : null}
          </section>
        );
      })}
    </div>
  );
}
