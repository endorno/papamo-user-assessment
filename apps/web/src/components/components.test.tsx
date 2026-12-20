import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exerciseByKey, MASTER_VERSION, reportContentSchema, RuleBasedReportGenerator } from '@papamo/shared';
import { ObservationNotes } from './CoachMenu';
import { ChildStatusBadge } from './ChildStatusBadge';
import { ConfirmDialog } from './ConfirmDialog';
import { CopyCode } from './CopyCode';
import { ChildMemberNumber, MemberNumberInput } from './MemberNumber';
import { RadarChart } from './RadarChart';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('共通UI', () => {
  it('状態バッジは色だけでなく記号と説明を表示する', () => {
    render(<ChildStatusBadge state={{ key: 'due', label: '次回まであと3日', daysLeft: 3, order: 0.5 }} />);
    expect(screen.getByText('次回まであと3日')).toHaveTextContent('!');
  });

  it('次回予定のバッジは一覧に収まるよう年を省いて表示する', () => {
    render(<ChildStatusBadge state={{ key: 'ok', label: '次回 2026-12-12 予定', dueDate: '2026-12-12', order: 2 }} />);
    expect(screen.getByText('次回 12月12日 予定')).toBeInTheDocument();
    expect(screen.queryByText(/2026/)).not.toBeInTheDocument();
  });

  it('共有コードをクリップボードへコピーし、結果を通知する', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<CopyCode code="ABCD-EFGH" label="担当に追加するコード" description="説明" />);
    fireEvent.click(screen.getByRole('button', { name: 'コピー' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('コピーしました'));
    expect(writeText).toHaveBeenCalledWith('ABCD-EFGH');
  });

  it('会員番号は名前の横に出し、読み上げでは「会員番号」と添える。仮の番号には印を付ける', () => {
    const { container } = render(<ChildMemberNumber memberNumber="CR12345" />);
    expect(container).toHaveTextContent('会員番号 CR12345');
    cleanup();
    render(<ChildMemberNumber memberNumber="CR00000" />);
    expect(screen.getByText('（仮）')).toBeInTheDocument();
    expect(screen.getByText('CR00000', { exact: false })).toHaveAttribute('title', expect.stringContaining('仮の会員番号'));
  });

  it('会員番号の入力欄は「CR」を欄の外に固定し、半角数字に絞る（桁数は問わない。全角はそろえ、貼り付けた「CR」は落とす）', () => {
    const onChange = vi.fn();
    render(<><label htmlFor="member-number">会員番号</label><MemberNumberInput id="member-number" value="" onChange={onChange} /></>);
    const input = screen.getByLabelText('会員番号');
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByText('CR')).toBeInTheDocument();
    // 桁数が決まっていないことが伝わるよう、例は5桁と6桁の2つを見せる。
    expect(input).toHaveAccessibleDescription(expect.stringContaining('半角数字で入力してください（例：12345、123456）'));
    expect(input).toHaveAccessibleDescription(expect.stringContaining('00000'));

    fireEvent.change(input, { target: { value: '１２３４５' } });
    expect(onChange).toHaveBeenLastCalledWith('12345');
    fireEvent.change(input, { target: { value: 'ｃｒ123456' } });
    expect(onChange).toHaveBeenLastCalledWith('123456');
    fireEvent.change(input, { target: { value: '1234567' } });
    expect(onChange).toHaveBeenLastCalledWith('1234567');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('会員番号の入力欄は数字以外と上限の20桁を超える分を受け付けず、理由を欄の下に出す', () => {
    const onChange = vi.fn();
    render(<><label htmlFor="member-number">会員番号</label><MemberNumberInput id="member-number" value="1234" onChange={onChange} /></>);
    const input = screen.getByLabelText('会員番号');

    fireEvent.change(input, { target: { value: '1234a' } });
    expect(onChange).toHaveBeenLastCalledWith('1234');
    expect(screen.getByRole('status')).toHaveTextContent('数字以外は入力できません');

    onChange.mockClear();
    fireEvent.change(input, { target: { value: '1'.repeat(20) } });
    expect(onChange).toHaveBeenLastCalledWith('1'.repeat(20));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    onChange.mockClear();
    fireEvent.change(input, { target: { value: '1'.repeat(21) } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('20桁より長い入力は受け付けていません');

    // 欄を離れたら案内を消す。
    fireEvent.blur(input);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('破壊操作の確認はモーダルダイアログで行う', () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog open title="削除しますか？" message="取り消せません。" confirmLabel="削除する" onCancel={onCancel} onConfirm={vi.fn()} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('open');
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('取り消せない操作はキャンセルから始め、3つ目の選択肢も出せる', () => {
    const secondary = vi.fn();
    render(
      <ConfirmDialog
        open
        title="削除しますか？"
        message="取り消せません。"
        confirmLabel="削除する"
        secondary={{ label: '前回を編集する', onClick: secondary }}
        detail={<p>前回：第1回</p>}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'キャンセル' })).toHaveFocus();
    expect(screen.getByText('前回：第1回')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '前回を編集する' }));
    expect(secondary).toHaveBeenCalledOnce();
  });

  it('確認を促す操作は確定ボタンから始め、同じ画面に2つ置いても見出しidが衝突しない', () => {
    const { container } = render(
      <>
        <ConfirmDialog open tone="primary" title="始めますか？" message="説明" confirmLabel="始める" onCancel={vi.fn()} onConfirm={vi.fn()} />
        <ConfirmDialog open={false} tone="primary" title="戻しますか？" message="説明" confirmLabel="戻す" onCancel={vi.fn()} onConfirm={vi.fn()} />
      </>,
    );
    expect(screen.getByRole('button', { name: '始める' })).toHaveFocus();
    const ids = [...container.querySelectorAll('dialog')].map((dialog) => dialog.getAttribute('aria-labelledby'));
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it('レーダーは前回と今回、未開放種目を読み上げ可能にする', async () => {
    const data = {
      lv: { post: 8, eyeh: 7, hand: 6 },
      observations: {},
      observationNotes: {},
      engagement: {},
      troubles: [],
      copm: [],
    };
    const report = reportContentSchema.parse(await new RuleBasedReportGenerator().generate({
      child: { name: 'はると', honorific: 'kun', grade: '小学1年生', gradeCode: 'e1', ageHint: '6〜7歳', ageGroup: 'sch', joinedMonth: '2026-03' },
      coach: { displayName: 'さとうコーチ' },
      assessment: { seqNo: 2, assessedOn: '2026-09-01', unlockExt: false, data },
      previous: { seqNo: 1, assessedOn: '2026-06-01', unlockExt: false, data: { ...data, lv: { post: 5, eyeh: 6, hand: 6 } } },
      master: { version: MASTER_VERSION },
      generatedAt: '2026-09-01T00:00:00.000Z',
    }));
    render(<RadarChart report={report} extUnlocked={false} />);
    expect(screen.getByRole('img', { name: '5種目の到達レベル' })).toHaveTextContent('半年目以降');
    expect(screen.getByText('前回')).toBeInTheDocument();
    expect(screen.getByText('今回')).toBeInTheDocument();
  });

  describe('保存済みのレポートの種目名・上限（マスタを変えたあと）', () => {
    async function savedReport() {
      const report = reportContentSchema.parse(await new RuleBasedReportGenerator().generate({
        child: { name: 'はると', honorific: 'kun', grade: '小学1年生', gradeCode: 'e1', ageHint: '6〜7歳', ageGroup: 'sch', joinedMonth: '2026-03' },
        coach: { displayName: 'さとうコーチ' },
        assessment: {
          seqNo: 1,
          assessedOn: '2026-09-01',
          unlockExt: false,
          data: { lv: { post: 8, eyeh: 7, hand: 6 }, observations: {}, observationNotes: { post: 'ふらつく' }, engagement: {}, troubles: [], copm: [] },
        },
        master: { version: MASTER_VERSION },
        generatedAt: '2026-09-01T00:00:00.000Z',
      }));
      // 作成後にマスタの名前・上限が変わった状況を、保存側の値を書き換えて再現する。
      return {
        ...report,
        levels: report.levels.map((level) => level.key === 'post'
          ? { ...level, name: '保存時の種目名', clinicalName: '保存時の力の名前', maxLv: 25 }
          : level),
      };
    }

    it('レーダーの軸ラベルは、レポートに保存した力の名前で描く', async () => {
      render(<RadarChart report={await savedReport()} extUnlocked={false} showLevels />);
      expect(screen.getByRole('img', { name: '5種目の到達レベル' })).toHaveTextContent('保存時の力の名前');
      expect(screen.getByRole('img', { name: '5種目の到達レベル' })).not.toHaveTextContent(exerciseByKey('post').clinicalName);
    });

    it('力の名前を保存していない古いレポートは、マスタの名前で描く', async () => {
      const report = await savedReport();
      const legacy = { ...report, levels: report.levels.map(({ clinicalName: _clinicalName, ...level }) => level) };
      render(<RadarChart report={legacy} extUnlocked={false} showLevels />);
      expect(screen.getByRole('img', { name: '5種目の到達レベル' })).toHaveTextContent(exerciseByKey('post').clinicalName.split('/')[0]!);
    });

    it('観察された様子は、レポートに保存した種目名・力の名前・上限で描く', async () => {
      render(<ObservationNotes report={await savedReport()} />);
      expect(screen.getByText('保存時の種目名（保存時の力の名前）')).toBeInTheDocument();
      expect(screen.getByText(/Lv8\/25/)).toBeInTheDocument();
    });
  });
});
