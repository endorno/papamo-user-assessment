import { GRADES, GRADUATED, type GradeChoice, type GradeCode } from '../master/grades';
import { schoolYear } from './date';

export interface GradeSnapshot {
  code: GradeChoice;
  name: string;
  ageHint: string;
  ageGroup: 'pre' | 'sch';
  graduated: boolean;
}

/** いちばん上の保存できる学年（高校3年生）。高校卒業以上は、この学年の前の年度として保存する。 */
const HIGHEST_GRADE_CODE: GradeCode = 'h3';

export function gradeAt(
  child: { gradeCode: GradeCode; gradeBaseYear: number },
  today: string,
): GradeSnapshot {
  const baseIndex = GRADES.findIndex((grade) => grade.code === child.gradeCode);
  const offset = schoolYear(today) - child.gradeBaseYear;
  const index = Math.min(baseIndex + offset, GRADES.length - 1);
  const grade = GRADES[Math.max(0, index)];
  if (!grade) {
    throw new Error(`学年の計算に失敗しました: ${child.gradeCode}`);
  }

  if (baseIndex + offset >= GRADES.length) {
    return { ...GRADUATED, graduated: true };
  }

  return { ...grade, graduated: false };
}

/**
 * 登録・編集で選んだ「いまの学年」を、保存する学年と年度にする。選んだ学年をいまの年度の基準にし、次の4月から進級する。
 * 高校卒業以上は保存できる学年に無いので「前の年度の高校3年生」にする（gradeAt で高校卒業以上に戻る。
 * 高校3年生の子が4月を越えたときと同じ値なので、DB に新しい値は増えない）。学年を保存するときは必ずここを通す。
 */
export function storedGradeOf(choice: GradeChoice, today: string): { gradeCode: GradeCode; gradeBaseYear: number } {
  const year = schoolYear(today);
  if (choice === GRADUATED.code) return { gradeCode: HIGHEST_GRADE_CODE, gradeBaseYear: year - 1 };
  return { gradeCode: choice, gradeBaseYear: year };
}
