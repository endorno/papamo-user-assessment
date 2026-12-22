import { describe, expect, it } from 'vitest';

import { GRADES } from '../master/grades';
import {
  BULK_IMPORT_MAX_MEMBER_EMAILS,
  parseChildBulkImportCells,
  parseCoachBulkImportCells,
  type ChildBulkImportCells,
} from './bulk-import';
import { MEMBER_NUMBER_FORMAT_MESSAGE } from './member-number';

const cells: ChildBulkImportCells = {
  memberNumber: 'CR12345',
  name: 'はると',
  honorific: 'くん',
  gender: '男の子',
  grade: '小学1年生',
  joinedMonth: '2025-04',
  ownerEmail: 'sato@example.com',
  memberEmails: '',
};

function parsed(overrides: Partial<ChildBulkImportCells>) {
  const result = parseChildBulkImportCells({ ...cells, ...overrides });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function errorOf(overrides: Partial<ChildBulkImportCells>) {
  const result = parseChildBulkImportCells({ ...cells, ...overrides });
  if (result.ok) throw new Error('エラーになりませんでした。');
  return result.error;
}

describe('一括登録：お子さまの行', () => {
  it('画面の表記どおりの値を、登録の入力にそろえる', () => {
    expect(parsed({})).toEqual({
      child: { memberNumber: 'CR12345', name: 'はると', honorific: 'kun', gender: 'boy', gradeCode: 'e1', joinedMonth: '2025-04' },
      ownerEmail: 'sato@example.com',
      memberEmails: [],
    });
  });

  it('会員番号は数字だけでも・全角でも・小文字でも受け付ける', () => {
    expect(parsed({ memberNumber: '12345' }).child.memberNumber).toBe('CR12345');
    expect(parsed({ memberNumber: '１２３４５' }).child.memberNumber).toBe('CR12345');
    expect(parsed({ memberNumber: ' cr12345 ' }).child.memberNumber).toBe('CR12345');
    expect(parsed({ memberNumber: 'ＣＲ００１２３' }).child.memberNumber).toBe('CR00123');
    // 桁数は決めていない。
    expect(parsed({ memberNumber: '123456' }).child.memberNumber).toBe('CR123456');
    expect(parsed({ memberNumber: 'CR1234' }).child.memberNumber).toBe('CR1234');
  });

  it('会員番号が空・数字以外を含む・長すぎるなら、直し方を添えて止める', () => {
    expect(errorOf({ memberNumber: '' })).toContain('CR00000（仮の番号）');
    expect(errorOf({ memberNumber: 'CR1234A' })).toBe(MEMBER_NUMBER_FORMAT_MESSAGE);
    expect(errorOf({ memberNumber: 'CR12-345' })).toBe(MEMBER_NUMBER_FORMAT_MESSAGE);
    expect(errorOf({ memberNumber: '1'.repeat(21) })).toBe(MEMBER_NUMBER_FORMAT_MESSAGE);
    expect(errorOf({ memberNumber: 'AB12345' })).toBe(MEMBER_NUMBER_FORMAT_MESSAGE);
  });

  it('敬称・性別は画面の表記・コードのどちらでもよく、性別の空欄は「選ばない」', () => {
    expect(parsed({ honorific: 'ちゃん' }).child.honorific).toBe('chan');
    expect(parsed({ honorific: ' SAN ' }).child.honorific).toBe('san');
    expect(parsed({ gender: '女' }).child.gender).toBe('girl');
    expect(parsed({ gender: 'boy' }).child.gender).toBe('boy');
    expect(parsed({ gender: '' }).child.gender).toBe('unspecified');
    expect(parsed({ gender: '選ばない' }).child.gender).toBe('unspecified');
    expect(errorOf({ honorific: '様' })).toBe('敬称は くん・ちゃん・さん のどれかにしてください。');
    expect(errorOf({ gender: 'その他' })).toContain('性別は');
  });

  it('学年は表示名・目安の年齢つき・「生」を省いた形・略し方・コードのどれでもよい', () => {
    for (const grade of GRADES) {
      expect(parsed({ grade: grade.name }).child.gradeCode).toBe(grade.code);
      expect(parsed({ grade: `${grade.name}（${grade.ageHint}）` }).child.gradeCode).toBe(grade.code);
    }
    expect(parsed({ grade: '年中 (4〜5歳)' }).child.gradeCode).toBe('k2');
    // 年齢が目安と違うと、どちらの学年か決められないので止める。
    expect(errorOf({ grade: '年中（5〜6歳）' })).toContain('学年は');
    expect(parsed({ grade: '小学１年' }).child.gradeCode).toBe('e1');
    expect(parsed({ grade: '小1' }).child.gradeCode).toBe('e1');
    expect(parsed({ grade: '中３' }).child.gradeCode).toBe('j3');
    expect(parsed({ grade: '高2' }).child.gradeCode).toBe('h2');
    expect(parsed({ grade: 'K2' }).child.gradeCode).toBe('k2');
    expect(errorOf({ grade: '未就園' })).toContain('学年は');
    // 高校卒業以上も選べる。シートの、ツールの学年の外の値は、年少・高校卒業以上として受ける。
    expect(parsed({ grade: '高校卒業以上' }).child.gradeCode).toBe('graduated');
    expect(parsed({ grade: '高校卒業以上（18歳以上）' }).child.gradeCode).toBe('graduated');
    expect(parsed({ grade: '2歳以下' }).child.gradeCode).toBe('k1');
    expect(parsed({ grade: '19歳以上' }).child.gradeCode).toBe('graduated');
    expect(errorOf({ grade: '3歳以下' })).toContain('学年は');
    expect(errorOf({ grade: '小7' })).toContain('学年は');
  });

  it('入会月は年月・日付・漢字の書き方をそろえ、存在しない月は止める', () => {
    expect(parsed({ joinedMonth: '2025/4' }).child.joinedMonth).toBe('2025-04');
    expect(parsed({ joinedMonth: '2025/04/01' }).child.joinedMonth).toBe('2025-04');
    expect(parsed({ joinedMonth: '2025-4-15' }).child.joinedMonth).toBe('2025-04');
    expect(parsed({ joinedMonth: '2025年4月' }).child.joinedMonth).toBe('2025-04');
    expect(parsed({ joinedMonth: '２０２５年１２月１日' }).child.joinedMonth).toBe('2025-12');
    expect(errorOf({ joinedMonth: '2025-13' })).toContain('入会月は');
    expect(errorOf({ joinedMonth: '4月' })).toContain('入会月は');
  });

  it('お名前は前後の空白を落とし、空・31文字以上は止める', () => {
    expect(parsed({ name: ' はると ' }).child.name).toBe('はると');
    expect(errorOf({ name: '  ' })).toBe('お名前は1〜30文字で入れてください。');
    expect(errorOf({ name: 'あ'.repeat(31) })).toBe('お名前は1〜30文字で入れてください。');
  });

  it('メールアドレスは小文字にそろえ、ほかの担当はいろいろな区切りで並べられる（重なりとオーナーは除く）', () => {
    const entry = parsed({
      ownerEmail: ' Sato@Example.com ',
      memberEmails: 'suzuki@example.com、TANAKA@example.com; sato@example.com\nsuzuki@example.com ｙａｍａ@example.com',
    });
    expect(entry.ownerEmail).toBe('sato@example.com');
    expect(entry.memberEmails).toEqual(['suzuki@example.com', 'tanaka@example.com', 'yama@example.com']);
  });

  it('メールアドレスが空・形が違う・ほかの担当が多すぎるときは止める', () => {
    expect(errorOf({ ownerEmail: '' })).toBe('オーナーのメールアドレスが空です。');
    expect(errorOf({ ownerEmail: 'sato' })).toBe('オーナーのメールアドレス「sato」の形が正しくありません。');
    expect(errorOf({ memberEmails: 'a@example.com, b' })).toBe('ほかの担当のメールアドレス「b」の形が正しくありません。');
    const tooMany = Array.from({ length: BULK_IMPORT_MAX_MEMBER_EMAILS + 1 }, (_, index) => `m${index}@example.com`).join(',');
    expect(errorOf({ memberEmails: tooMany })).toContain(`${BULK_IMPORT_MAX_MEMBER_EMAILS}名まで`);
  });

  it('直す必要のある欄をまとめて伝える（1つずつ直して流し直さなくてよいように）', () => {
    const error = errorOf({ memberNumber: '12-AB', honorific: '', grade: '', joinedMonth: '', ownerEmail: '' });
    expect(error).toContain(MEMBER_NUMBER_FORMAT_MESSAGE);
    expect(error).toContain('敬称は');
    expect(error).toContain('学年は');
    expect(error).toContain('入会月は');
    expect(error).toContain('オーナーのメールアドレスが空です。');
  });
});

describe('一括登録：コーチの行', () => {
  const coach = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', email: 'Sato@Example.com', displayName: 'さとう' };

  it('表示名は画面と同じく末尾の「コーチ」を落とし、メールアドレスは小文字にそろえる', () => {
    expect(parseCoachBulkImportCells({ ...coach, displayName: ' さとうコーチ ' })).toEqual({
      ok: true,
      value: { id: coach.id, email: 'sato@example.com', displayName: 'さとう' },
    });
  });

  it('表示名の空欄は「指定なし」（登録済みのコーチの表示名を変えない）', () => {
    for (const displayName of ['', '  ', '　']) {
      expect(parseCoachBulkImportCells({ ...coach, displayName })).toEqual({
        ok: true,
        value: { id: coach.id, email: 'sato@example.com', displayName: null },
      });
    }
  });

  it('ユーザーID・メールアドレス・表示名の誤りをまとめて伝える（「コーチ」だけは指定したが空になるので誤り）', () => {
    const result = parseCoachBulkImportCells({ id: 'sato', email: 'sato', displayName: 'コーチ' });
    expect(result).toEqual({
      ok: false,
      error: 'メニュー構築サイトのユーザーIDの形が正しくありません。 メールアドレス「sato」の形が正しくありません。 表示名を入力してください。',
    });
    expect(parseCoachBulkImportCells({ ...coach, displayName: 'あ'.repeat(31) })).toEqual({
      ok: false,
      error: '表示名は30文字以内で入力してください。',
    });
  });
});
