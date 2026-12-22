import { describe, expect, it } from 'vitest';

import { GRADE_CHOICES, GRADES } from '../master/grades';
import { gradeAt, storedGradeOf } from './grade';

describe('学年の自動進級', () => {
  it('4月1日を境に進級する', () => {
    const child = { gradeCode: 'e1' as const, gradeBaseYear: 2026 };
    expect(gradeAt(child, '2027-03-31').name).toBe('小学1年生');
    expect(gradeAt(child, '2027-04-01').name).toBe('小学2年生');
  });

  it('中学3年生の次は高校1年生に進む', () => {
    const child = { gradeCode: 'j3' as const, gradeBaseYear: 2026 };
    expect(gradeAt(child, '2026-04-01').name).toBe('中学3年生');
    expect(gradeAt(child, '2027-04-01').name).toBe('高校1年生');
  });

  it('高校3年生を超えたら卒業以上で止める', () => {
    const child = { gradeCode: 'h3' as const, gradeBaseYear: 2026 };
    expect(gradeAt(child, '2026-04-01').name).toBe('高校3年生');
    expect(gradeAt(child, '2027-04-01')).toMatchObject({
      code: 'graduated',
      name: '高校卒業以上',
      graduated: true,
    });
  });

  it('選んだ学年は、保存して読み直すと同じ学年になる（高校卒業以上を含む）。次の4月から進級する', () => {
    for (const today of ['2026-12-23', '2027-03-31', '2027-04-01']) {
      for (const choice of GRADE_CHOICES) {
        const stored = storedGradeOf(choice.code, today);
        // 保存するのは年少〜高校3年生だけ（DB の制約と同じ）。
        expect(GRADES.map(({ code }) => code)).toContain(stored.gradeCode);
        expect(gradeAt(stored, today).code).toBe(choice.code);
      }
    }
    expect(gradeAt(storedGradeOf('e1', '2026-12-23'), '2027-04-01').code).toBe('e2');
  });

  it('高校卒業以上を選んだら、前の年度の高校3年生として保存し、何年たっても高校卒業以上のまま', () => {
    expect(storedGradeOf('graduated', '2026-12-23')).toEqual({ gradeCode: 'h3', gradeBaseYear: 2025 });
    expect(storedGradeOf('graduated', '2027-04-01')).toEqual({ gradeCode: 'h3', gradeBaseYear: 2026 });
    const stored = storedGradeOf('graduated', '2026-12-23');
    for (const today of ['2026-04-01', '2027-04-01', '2035-04-01']) {
      expect(gradeAt(stored, today)).toMatchObject({ code: 'graduated', name: '高校卒業以上', graduated: true });
    }
  });
});
