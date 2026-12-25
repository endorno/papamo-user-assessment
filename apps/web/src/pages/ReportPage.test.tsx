import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Route, Routes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';


import { MASTER_VERSION, REPORT_TITLE, RuleBasedReportGenerator, type ReportContent } from '@papamo/shared';

const auth = vi.hoisted(() => ({
  session: { access_token: 'test-token' },
  loading: false,
  signOut: vi.fn(),
  signInWithGoogle: vi.fn(),
}));

vi.mock('../auth/SupabaseAuthProvider', () => ({ useAuth: () => auth }));

import { ReportPage } from './ReportPage';
import { renderWithProviders } from '../test-utils';

let report: ReportContent;
let firstReport: ReportContent;

beforeAll(async () => {
  const generator = new RuleBasedReportGenerator();
  const child = { name: 'はると', honorific: 'kun' as const, grade: '小学1年生', gradeCode: 'e1' as const, ageHint: '6〜7歳', ageGroup: 'sch' as const, joinedMonth: '2026-03' };
  const previous = {
    seqNo: 1,
    assessedOn: '2026-06-01',
    unlockExt: false,
    data: {
      lv: { post: 5, eyeh: 5, hand: 5 },
      observations: { post: ['指示理解の難しさ'], eyeh: [], hand: [] },
      observationNotes: {},
      engagement: { dur: 1, sup: 2 },
      troubles: ['姿勢がすぐ崩れる／机に伏せる・寝転がる', '忘れ物・なくし物が多い'],
      copm: [
        { text: '自分で決めた目標', memo: '', performance: 5, satisfaction: 5, importance: 4 },
        { text: '姿勢よく座れるようになる', memo: '', performance: 3, satisfaction: 3, importance: 9 },
      ],
    },
  };
  const common = {
    child,
    coach: { displayName: 'さとうコーチ' },
    master: { version: MASTER_VERSION },
    generatedAt: '2026-09-01T00:00:00.000Z',
  };
  firstReport = await generator.generate({ ...common, assessment: previous });
  report = await generator.generate({
    ...common,
    assessment: {
      seqNo: 2,
      assessedOn: '2026-09-01',
      unlockExt: false,
      data: {
        lv: { post: 8, eyeh: 7, hand: 6 },
        observations: { post: [], eyeh: [], hand: [] },
        observationNotes: {},
        engagement: { dur: 3, sup: 3 },
        troubles: ['姿勢がすぐ崩れる／机に伏せる・寝転がる'],
        copm: [{ text: '姿勢よく座れるようになる', memo: '', performance: 6, satisfaction: 5, importance: 9 }],
      },
    },
    previous,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('レポート', () => {
  it('次の3か月の目標を先に並べて明示し、選ばなかった目標の採点も残す', async () => {
    const next = { ...firstReport.copm[0]!, continueNext: true };
    const ended = { ...firstReport.copm[1]!, continueNext: false, importance: 10, areas: [] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: { ...firstReport, copm: [ended, next] }, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();
    const sheet = await screen.findByRole('region', { name: 'レポート2ページ目' });
    const rows = within(within(sheet).getAllByRole('table')[0]!).getAllByRole('row').slice(2);
    expect(rows[0]).toHaveTextContent(next.text);
    expect(rows[0]).toHaveTextContent('次の3か月の目標');
    expect(rows[1]).toHaveTextContent(ended.text);
    expect(rows[1]).not.toHaveTextContent('次の3か月の目標');
    expect(rows[1]).toHaveTextContent(String(ended.performance));
    expect(sheet).not.toHaveTextContent('今回の振り返り');
  });
  it('初回レポートは保護者向けの2枚で、1枚目にスコアと種目ごとの力を出す', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const firstSheet = await screen.findByRole('region', { name: 'レポート1ページ目' });
    expect(firstSheet).toHaveTextContent('本体（ご家庭説明用）｜Page 1');
    expect(within(firstSheet).getByRole('heading', { level: 1 })).toHaveTextContent('はるとくんのスコア');
    expect(firstSheet).toHaveTextContent('アセスメント日：2026年6月1日');
    // 年齢は保存しないため、学年から引いた目安を名前に添える。担当コーチの行は出さない。
    expect(firstSheet).toHaveTextContent('はるとくん（6〜7歳）小学1年生');
    expect(firstSheet).not.toHaveTextContent('担当');
    expect(firstSheet).toHaveTextContent('へやすぽアシスト');
    // 1ページ目の先頭にレポートの正式名称の帯を置く（2ページ目には付けない）。
    expect(firstSheet).toHaveTextContent(REPORT_TITLE);
    expect(screen.getByRole('region', { name: 'レポート2ページ目' })).not.toHaveTextContent(REPORT_TITLE);
    expect(screen.getByRole('region', { name: 'レポート2ページ目' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'レポート3ページ目' })).not.toBeInTheDocument();

    // 図の読み方は「運動の土台となる力」の見出しのすぐ下。総合点の分母は実施した種目（基本3種目 × 30）だけで数える。
    const hero = screen.getByRole('region', { name: '運動の土台となる力' });
    expect(hero).toHaveTextContent(/^運動の土台となる力できた・できなかったの採点ではなく/);
    expect(hero).toHaveTextContent(/今の到達\s*15\s*\/90（実施した3種目の合計）/);
    // 未開放の種目は「未実施」と表示し、凡例は前回と重ねる比較のときだけ出す。
    expect(screen.getByRole('img', { name: '5種目の到達レベル' })).toHaveTextContent('未実施');
    expect(screen.getByRole('img', { name: '5種目の到達レベル' })).not.toHaveTextContent('半年目以降');
    expect(screen.queryByText('今回')).not.toBeInTheDocument();

    // 帯の上限まで届いた帯の力が「できている力」、取り組み中の帯の力が「次に高めたい力」。その下に取り組み中の帯のブロック。
    const abilities = within(hero).getByRole('region', { name: /実施した種目ごとの、できている力／次に高めたい力/ });
    // ラインウォーク Lv5 はまだ通過した帯がないので、できている力を出さない。
    expect(abilities).toHaveTextContent('ラインウォークLv5/30次に高めたい力体の軸を保ったまま動く力（目を閉じても保てる）①バランス②姿勢③眼球運動');
    expect(abilities).toHaveTextContent('お手玉キャッチLv5/30できている力飛んでくるものを目で捉えて、タイミングを合わせる力次に高めたい力自分の動きの結果を見て、手を合わせる力');
    // 当日の様子の注記は、その種目のところに添える。
    expect(abilities).toHaveTextContent('当日の様子（指示理解の難しさ）');
    // 優先テーマ・強みのカードと、未測定の注記は出さない。
    expect(firstSheet).not.toHaveTextContent('これから特に伸ばしたい力');
    expect(firstSheet).not.toHaveTextContent('強み（いま伸びているところ）');
    expect(firstSheet).not.toHaveTextContent('今回まだ測っていません');
    expect(within(firstSheet).getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent?.replace(/アルゴリズム調整中.*$/, ''))).toEqual([
      '実施した種目ごとの、できている力／次に高めたい力',
      '取り組みの様子',
    ]);
    // 暫定の箇所はコーチに分かるよう画面に目印を出し、PDFには出さない。
    const tuningTags = screen.getAllByText(/アルゴリズム調整中/);
    expect(tuningTags.length).toBeGreaterThan(0);
    for (const tag of tuningTags) expect(tag).toHaveAttribute('data-print-hidden');
  });

  it('2枚目は最重要の領域・2系統のピラミッド・目標・困りごとの背景・振り返りの予定の順に並べる', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const sheet = await screen.findByRole('region', { name: 'レポート2ページ目' });
    expect(sheet).toHaveTextContent('本体（ご家庭説明用）｜Page 2');
    expect(within(sheet).getByRole('heading', { level: 1 })).toHaveTextContent('発達ピラミッドから見る、育てるべき領域');
    expect(within(sheet).getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent?.replace(/アルゴリズム調整中.*$/, ''))).toEqual([
      '最重要にすべき領域',
      'ご家族・本人の目標',
      '困りごとの背景にありそうな力',
      '今の困りごとが続いた場合に起こりうること',
      '次回の振り返りスケジュール',
    ]);

    const focus = within(sheet).getByRole('region', { name: /最重要にすべき領域/ });
    const focusItems = within(focus).getAllByRole('listitem');
    expect(focusItems).toHaveLength(3);
    // 両方に当たる姿勢と、目標だけの前庭覚・姿勢調整を選び、下の段から並べる。
    expect(focusItems.map((item) => item.querySelector('strong')?.textContent)).toEqual(['前庭覚', '姿勢', '姿勢調整']);
    // ブロック名の横に定義（「〜力」）、本文にどうやって育つかを句点つきで出す。育つとどうなるかや目標の名前は書かない（PdM の文言変更依頼。2026-12-04）。
    expect(focusItems[0]).toHaveTextContent('1前庭覚重力の向きと体の傾きを感じ取る力');
    expect(focusItems[0]).toHaveTextContent('揺れ・回転・傾きを体で受け止め、姿勢を戻す経験を重ねることで育っていきます。');
    expect(focus).not.toHaveTextContent('ここが育つと');
    expect(focus).not.toHaveTextContent('目標「');
    expect(focus).not.toHaveTextContent('達成');

    // ピラミッドは5段で、上の段ほど狭い。目標ブロック（赤い塗り）と課題ブロック（青い太枠）を描き分け、凡例を上に置く。
    expect(sheet).toHaveTextContent('いまは該当なし目標から必要になる力アセスメント結果・お困りごとから出ている課題両方に当たる');
    const pyramidRows = sheet.querySelectorAll('[class*="pyramidRow"]');
    expect(pyramidRows).toHaveLength(5);
    expect(pyramidRows[0]?.className).toMatch(/pyramidTier5/);
    expect(pyramidRows[4]?.className).toMatch(/pyramidTier1/);
    expect(within(sheet).getByText('前庭覚', { selector: '[class*="pyramidCell"]' }).className).toMatch(/pyramidGoal/);
    expect(within(sheet).getByText('姿勢', { selector: '[class*="pyramidCell"]' }).className).toMatch(/pyramidBoth/);
    expect(within(sheet).getByText('視覚', { selector: '[class*="pyramidCell"]' }).className).toMatch(/pyramidIssue/);
    expect(within(sheet).getByText('聴覚', { selector: '[class*="pyramidCell"]' }).className).toMatch(/pyramidNone/);

    // 目標は重要度の高い順。現在の状態は遂行度・満足度の2段の見出しにする。優先する領域は保護者向けには出さない。
    const goalTable = within(sheet).getAllByRole('table')[0]!;
    expect(goalTable).not.toHaveTextContent('優先する領域');
    expect(goalTable).toHaveTextContent('ご家庭の重要度');
    expect(within(goalTable).getByRole('columnheader', { name: '現在の状態 （10段階）' })).toHaveAttribute('colspan', '2');
    expect(within(goalTable).getAllByRole('row')[1]).toHaveTextContent('遂行度満足度');
    const goalRows = within(goalTable).getAllByRole('row').slice(2);
    expect(goalRows.map((row) => row.textContent)).toEqual([
      '次の3か月の目標姿勢よく座れるようになる933',
      '次の3か月の目標自分で決めた目標455',
    ]);

    // 困りごとの背景は、お困りごとをドメインごとに1行にまとめ、優先して見る土台をブロックの名前で出す。
    const backgroundTable = within(sheet).getAllByRole('table')[1]!;
    expect(within(backgroundTable).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual([
      '🏠忘れ物・なくし物が多いまわりとの位置関係をつかむ力身体の位置',
      '🧍姿勢がすぐ崩れる／机に伏せる・寝転がる自分の体の位置と力加減をつかむ力ボディイメージ',
    ]);

    // 測定の裏づけ（学年の目安より下の種目）と、1つ先の段階でお困りごとのカテゴリに合う懸念。
    const risk = within(sheet).getByRole('region', { name: /今の困りごとが続いた場合に起こりうること/ });
    expect(risk).toHaveTextContent('測定の裏づけ小学1年生の目安と比べて、到達が低めの種目があります：ラインウォーク Lv5/30（目安 Lv10ごろ）／お手玉キャッチ Lv5/30（目安 Lv10ごろ）／グーパータッチ Lv5/30（目安 Lv10ごろ）');
    expect(risk).toHaveTextContent('小2ごろ約1学年先（自己効力感の形成）「自分はできる」という自信を育てる時期です。このまま土台が細いままだと、忘れ物が増えるといったことが起きやすくなります。');
    expect(risk).not.toHaveTextContent('小4ごろ');
    expect(risk).toHaveTextContent('必ずこうなるという意味ではありません。');

    const schedule = within(sheet).getByRole('region', { name: '次回の振り返りスケジュール' });
    expect(schedule).toHaveTextContent('3か月レビュー2026年9月1日ごろ');
    expect(schedule).toHaveTextContent('6か月レビュー2026年12月1日ごろ');
    expect(sheet).toHaveTextContent('本レポートは運動課題の到達段階の記録であり、診断ではありません。');
    // お困り度と6か月ロードマップは廃止した。
    expect(screen.queryByText(/ご家庭のお困り度/)).not.toBeInTheDocument();
    expect(screen.queryByText(/6か月成長ロードマップ/)).not.toBeInTheDocument();
  });

  it('どのレポートでも、最後の紙面に付録の図を付ける（保護者向けPDFにも入る）', async () => {
    for (const current of [firstReport, report]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: current, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
      renderReportPage();
      const appendix = await screen.findByRole('region', { name: '付録' });
      expect(within(appendix).getByRole('img', { name: /成長とともに変わる 学校・生活で求められる力/ })).toBeInTheDocument();
      expect(appendix).not.toHaveAttribute('data-coach-only');
      expect([...document.querySelectorAll('.sheet')].at(-1)).toBe(appendix);
      cleanup();
    }
  });

  it('比較レポートも同じ2枚構成で、前回との差を添える', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const firstSheet = await screen.findByRole('region', { name: 'レポート1ページ目' });
    expect(within(firstSheet).getByRole('heading', { level: 1 })).toHaveTextContent('はるとくんのスコア');
    expect(firstSheet).toHaveTextContent('アセスメント日：2026年9月1日（前回 2026年6月1日）');
    expect(firstSheet).toHaveTextContent('色の濃い線が今回、点線が3か月前です。');
    expect(screen.getByText('前回')).toBeInTheDocument();
    expect(screen.getByText('今回')).toBeInTheDocument();
    expect(within(firstSheet).getByRole('region', { name: /実施した種目ごとの/ })).toHaveTextContent('ラインウォークLv8/30（▲3）');
    expect(firstSheet).toHaveTextContent('3か月でできるようになったこと');
    expect(screen.getByRole('region', { name: 'レポート2ページ目' })).toHaveTextContent('前回 3');
    expect(screen.queryByRole('region', { name: 'レポート3ページ目' })).not.toBeInTheDocument();
  });

  it('目標の遂行度・満足度が前回から上がったときだけ、点数の横に▲で差を添える', async () => {
    const goal = { ...report.copm[0]!, satisfaction: 2, satisfactionDelta: -1 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: { ...report, copm: [goal] }, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const secondSheet = await screen.findByRole('region', { name: 'レポート2ページ目' });
    const goalTable = within(secondSheet).getAllByRole('table')[0]!;
    const cells = within(within(goalTable).getByText('姿勢よく座れるようになる').closest('tr')!).getAllByRole('cell');
    expect(cells[3]).toHaveTextContent('6▲3前回 3');
    expect(cells[4]).toHaveTextContent('2前回 3');
    expect(cells[4]).not.toHaveTextContent('▲');
  });

  it('先頭にコーチ用の紙面（方針とメニューの方向性・観察された様子）を置き、切れ目のあとに本体の紙面を続ける', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const menuSheet = await screen.findByRole('region', { name: 'コーチ向け 方針とメニューの方向性' });
    const observationSheet = screen.getByRole('region', { name: 'コーチ向け 観察された様子・つまずき方' });
    const firstParentSheet = screen.getByRole('region', { name: 'レポート1ページ目' });
    expect(menuSheet.compareDocumentPosition(observationSheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(observationSheet.compareDocumentPosition(firstParentSheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 切れ目は画面だけに出し、コーチ用の紙面は保護者向けPDFから外す目印を付ける。
    expect(screen.getByText('ここからは本体（ご家庭説明用）').closest('[data-print-hidden]')).not.toBeNull();
    for (const sheet of [menuSheet, observationSheet]) {
      expect(sheet).toHaveAttribute('data-coach-only');
      // 誤って家庭に渡さないよう、見出しバーに小ラベルを残す。
      expect(sheet).toHaveTextContent('コーチ用・保護者には渡さない');
    }
    expect(within(menuSheet).getByRole('heading', { level: 1 })).toHaveTextContent('方針とメニューの方向性');
    // 旧メニュー提案（主軸・次点・維持、目標への当て方）と、名前・担当のヘッダーは出さない。
    expect(menuSheet).not.toHaveTextContent('主軸');
    expect(menuSheet).not.toHaveTextContent('対応するメニューパッケージ');
    expect(menuSheet).not.toHaveTextContent('担当');

    // 目標ごとの優先する領域（保護者向けには出さない）。番号は本体の目標表の並び（重要度順）。
    expect(menuSheet).toHaveTextContent('◆ 目標ごとの優先する領域');
    const goalAreaTable = within(menuSheet).getByRole('table');
    expect(within(goalAreaTable).getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['①姿勢よく座れるようになる①前庭覚②姿勢③姿勢調整']);

    // 目標ブロックと課題ブロックのすべてを、両方→目標だけ→課題だけ、それぞれ下の段から並べる。
    expect(menuSheet).toHaveTextContent('◆ 目標と課題から導き出した領域ごとのメニュー');
    const areas = [...menuSheet.querySelectorAll('[class*="areaMenus"] > li')] as HTMLElement[];
    expect(areas.map((area) => area.querySelector('strong')?.textContent)).toEqual(['前庭覚', '姿勢', '姿勢調整', 'ボディイメージ']);
    expect(areas[1]).toHaveTextContent('対応する目標：①姿勢よく座れるようになる');
    expect(areas[3]).toHaveTextContent('対応する目標：なし（アセスメント・お困りごとから挙がった課題）');
    expect(areas[1]).toHaveTextContent('座る・立つを、力まずに保てるようにする。');
    expect(areas[1]).toHaveTextContent('おしり(お尻)歩き初級一人でも道具なし筋力が弱い、低緊張／体幹・全身');
    expect(within(areas[1]!).getByText('親子で')).toHaveAttribute('data-kind', 'withParent');
    expect(within(areas[1]!).getAllByText('一人でも')[0]).toHaveAttribute('data-kind', 'alone');

    // 観察メモは、どの種目にも記録が無ければ残すよう促す。
    expect(observationSheet).toHaveTextContent('見えた動作のチェックも自由記入もありません。');
  });

  it('PDFでページを分けられるよう、紙面に切れ目の印を付ける（領域が多くても紙面は1枚で、通し番号で並べる）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    // 初回のはるとくんは、目標ブロック3つと課題ブロック8つ（両方に当たる姿勢を1つと数えて10）。
    expect(firstReport.coach.areaMenus).toHaveLength(10);
    const menuSheet = await screen.findByRole('region', { name: 'コーチ向け 方針とメニューの方向性' });
    const areaList = menuSheet.querySelector('[class*="areaMenus"]')!;
    expect([...areaList.querySelectorAll('[class*="areaMenuNumber"]')].map((number) => number.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    // 領域の間で分けてよく、並べ方の説明は最後の領域と同じページに置く。
    expect(areaList).toHaveAttribute('data-page-split');
    expect(areaList).toHaveAttribute('data-page-keep-next');
    expect(menuSheet.querySelector('[data-page-body]')).toHaveTextContent('両方に当たるもの → 目標だけ → 課題だけ');
    // 見出しは毎ページに付け、「（つづき）」は分けた側でだけ見せる。
    const header = menuSheet.querySelector('[data-page-header]')!;
    expect(header).toHaveTextContent('コーチ用・保護者には渡さない');
    expect(header.querySelector('[data-page-continued]')).not.toBeVisible();

    const firstParentSheet = screen.getByRole('region', { name: 'レポート1ページ目' });
    expect(firstParentSheet.querySelector('[data-page-number]')).toHaveTextContent('1');
    expect(firstParentSheet.querySelector('[data-page-footer]')).toHaveTextContent('へやすぽアシスト');
    const secondParentSheet = screen.getByRole('region', { name: 'レポート2ページ目' });
    // 目標の表は行の間で分け、分けた先でも列の見出しを付け直す（サーバー側）。
    expect(within(secondParentSheet).getAllByRole('table')[0]!.querySelector('tbody')).toHaveAttribute('data-page-split');
    // 保護者向けは、コーチ向けの紙面からコーチ用の紙面を除いたページで切り出すため、コーチ用の印は紙面の単位でだけ付ける。
    for (const element of document.querySelectorAll('[data-coach-only]')) {
      expect(element).toHaveClass('sheet');
    }
  });

  it('自由記入の改行は残し、空行と多すぎる改行は詰める', async () => {
    const memo = '学校では\n\n\n座っていられる\n' + Array.from({ length: 12 }, (_, index) => `行${index + 1}`).join('\n');
    const goal = { ...firstReport.copm[0]!, memo };
    const exerciseNotes = [{ key: 'post' as const, lv: 5, observations: [], conditions: [], note: '踏み切りで右に流れる。\n\n声かけで立て直せた。' }];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: { ...firstReport, copm: [goal], coach: { ...firstReport.coach, exerciseNotes } }, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const secondSheet = await screen.findByRole('region', { name: 'レポート2ページ目' });
    const memoCell = within(secondSheet).getByText(/学校では/);
    expect(memoCell.textContent).toBe('学校では\n座っていられる\n行1\n行2\n行3\n行4\n行5\n行6 行7 行8 行9 行10 行11 行12');
    const observationSheet = screen.getByRole('region', { name: 'コーチ向け 観察された様子・つまずき方' });
    expect(within(observationSheet).getByText(/踏み切りで/).textContent).toBe('踏み切りで右に流れる。\n声かけで立て直せた。');
  });

  it('観察された様子は、記録のある種目だけ見えた動作と自由記入を出す', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const observationSheet = await screen.findByRole('region', { name: 'コーチ向け 観察された様子・つまずき方' });
    const lineWalk = within(observationSheet).getByRole('region', { name: 'ラインウォーク' });
    expect(lineWalk).toHaveTextContent('ラインウォーク（姿勢制御/動的バランス）／Lv5/30');
    expect(lineWalk).toHaveTextContent('指示理解の難しさ');
    expect(within(observationSheet).queryByRole('region', { name: 'お手玉キャッチ' })).not.toBeInTheDocument();
  });

  it('子どもページからメニューへ来たときは、読み込み後にコーチ用の紙面まで送る', async () => {
    const scrollIntoView = vi.fn();
    // jsdom には要素のスクロールがないため、差し替えて呼ばれたかだけを見る。
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderWithProviders(<ReportPage />, { route: '/reports/assessment-1#coach-menu', path: '/reports/:id' });

    const coachSheet = await screen.findByRole('region', { name: 'コーチ向け 方針とメニューの方向性' });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
    expect(scrollIntoView.mock.contexts[0]).toBe(coachSheet);
  });

  it('レポート作成後に入力が変更されていれば、印刷しない案内で知らせる', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: true, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const notice = await screen.findByText('このレポートを作ったあとに、入力が変更されています');
    const container = notice.closest('[role="status"]');
    expect(container).toHaveAttribute('data-print-hidden');
    expect(within(container as HTMLElement).getByRole('link', { name: '入力画面を開く' })).toHaveAttribute('href', '/assessments/assessment-1');
  });

  it('出力後に間違いに気づいても、レポート画面から入力画面へ戻れる', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    const editLink = await screen.findByRole('link', { name: '入力を修正する' });
    expect(editLink).toHaveAttribute('href', '/assessments/assessment-1');
    // 印刷・PDFには出さない操作バーに置く。
    expect(editLink.closest('[data-print-hidden]')).not.toBeNull();
  });

  it('次の回があって直せない回では、入力画面へのボタンを出さない', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: true, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    expect(await screen.findByRole('region', { name: 'レポート1ページ目' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '入力を修正する' })).not.toBeInTheDocument();
  });

  it('担当していない管理者には閲覧だけを許し、Googleドライブへの保存を始めない', async () => {
    const savedDrive = { folderUrl: null, parentFileUrl: null, coachFileUrl: null, savedAt: null, upToDate: false };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: true, readOnly: true, drive: savedDrive, access: 'admin' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    renderReportPage();

    expect(await screen.findByText('管理者として閲覧しています')).toBeInTheDocument();
    // 子どもページは担当していないと開けないので、管理画面のお子さまのページへ戻す。
    expect(screen.getByRole('link', { name: 'はるとくんのページへ' })).toHaveAttribute('href', '/admin/children/child-1');
    expect(screen.queryByRole('link', { name: '入力を修正する' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '入力画面を開く' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'コーチ向けPDF' })).toBeInTheDocument();
    expect(screen.queryByText(/Googleドライブに保存しています/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/report/drive'))).toBe(false);
  });

  it('操作バーには子どもページへの導線だけを置き、一覧へはヘッダーから戻る', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ report: firstReport, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    renderReportPage();

    expect(await screen.findByRole('link', { name: 'はるとくんのページへ' })).toHaveAttribute('href', '/children/child-1');
    expect(screen.queryByRole('link', { name: '一覧に戻る' })).not.toBeInTheDocument();
  });

  it('保護者向けPDFは本体の紙面だけをサーバーへ送り、ファイルとして保存する', async () => {
    const { fetchMock, click, createObjectURL, savedFileNames } = stubPdfDownload();
    renderReportPage();

    fireEvent.click(await screen.findByRole('button', { name: '保護者向けPDF' }));

    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const [url, init] = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/report/pdf'))!;
    expect(url).toBe('/api/assessments/assessment-1/report/pdf');
    expect(init?.method).toBe('POST');
    const { html } = JSON.parse(String(init?.body)) as { html: string };
    // 画面の本体の紙面をそのまま送り、操作ボタンやコーチ向けの紙面、暫定の目印など保護者に渡さないものは含めない。
    expect(html).toContain('はるとくんのスコア');
    expect(html).toContain('発達ピラミッドから見る、育てるべき領域');
    // 付録の図は、サーバーが読みに行かずに済むよう埋め込む。
    expect(html).toContain('src="data:image/svg+xml;base64,');
    expect(html).not.toContain('development-map.svg');
    expect(html).not.toContain('方針とメニューの方向性');
    expect(html).not.toContain('観察された様子・つまずき方');
    expect(html).not.toContain('ここからは本体');
    expect(html).not.toContain('アルゴリズム調整中');
    // 他の台帳と突き合わせやすいよう、会員番号を先頭に置く。
    expect(html).toContain('<title>CR12345_のびしろ発見レポート_はるとくん_第2回</title>');
    expect(html).not.toContain('保護者向けPDF');
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(savedFileNames).toEqual(['CR12345_のびしろ発見レポート_はるとくん_第2回.pdf']);
    expect(screen.getByRole('button', { name: '保護者向けPDF' })).toBeEnabled();
    // 画面ではコーチ向けの紙面を出したままにする。
    expect(screen.getByRole('region', { name: 'コーチ向け 方針とメニューの方向性' })).toBeInTheDocument();
  });

  it('Googleドライブの版が古ければ、開いたときに保護者向けとコーチ向けを1回だけ保存する', async () => {
    const { fetchMock, driveRequests } = stubDrive({ upToDate: false });
    renderReportPage();

    expect(await screen.findByText(/Googleドライブに保存しています/)).toBeInTheDocument();
    expect(await screen.findByText(/Googleドライブに保存しました/)).toHaveTextContent('（10月11日 14:32）');
    expect(driveRequests).toHaveLength(1);
    const body = driveRequests[0]!;
    expect(body.generatedAt).toBe(report.generatedAt);
    // 紙面はコーチ向け（先頭のコーチ用の紙面と本体）を1回だけ送る。保護者向けはサーバーがコーチ用の紙面を除いて書き出す。
    expect(body.html).toContain('<title>CR12345_のびしろ発見レポート_はるとくん_第2回_コーチ用</title>');
    expect(body.html).toContain('方針とメニューの方向性');
    expect(body.html).toContain('はるとくんのスコア');
    expect(body.html).toContain('data-coach-only');
    // 保存状態の案内は紙面に入れない。
    expect(body.html).not.toContain('Googleドライブに保存');
    // フォルダは開くたびにそろえる画面を通す（保存の後に Drive 上で動かされていても直る）。
    expect(screen.getByRole('link', { name: 'フォルダを開く' })).toHaveAttribute('href', '/children/01K7A3B4C5D6E7F8G9HJKM7K3Q/drive');
    // コーチ向けはダウンロードではなく、Googleドライブのファイルで開く。
    expect(screen.queryByRole('button', { name: 'コーチ向けPDF' })).not.toBeInTheDocument();
    const coachLink = screen.getByRole('link', { name: 'コーチ向けPDF（Googleドライブ）' });
    expect(coachLink).toHaveAttribute('href', 'https://drive.google.com/file/d/coach-file/view');
    expect(coachLink).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('button', { name: '保護者向けPDF' })).toBeEnabled();
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/report/drive'))).toHaveLength(1);
  });

  it('保存の途中経過を、段階の文字と進み具合のバーで示す', async () => {
    const stream = controlledDriveStream();
    stubDrive({ upToDate: false, replies: [stream.reply] });
    renderReportPage();

    const progress = await screen.findByRole('progressbar', { name: 'Googleドライブへの保存' });
    expect(progress).toHaveAttribute('aria-valuetext', '保護者向けのPDFを作っています（1/3）');
    expect(screen.getByText('ほかの画面に移っても保存は続きます。')).toBeInTheDocument();

    await act(async () => stream.send({ type: 'step', step: 'renderParent' }));
    await act(async () => stream.send({ type: 'step', step: 'renderCoach' }));
    expect(screen.getByText('コーチ向けのPDFを作っています（2/3）')).toBeInTheDocument();
    await act(async () => stream.send({ type: 'step', step: 'upload' }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
    expect(screen.getByText('Googleドライブに保存しています（3/3）')).toBeInTheDocument();

    await act(async () => {
      stream.send({ type: 'done', drive: SAVED_DRIVE });
      stream.close();
    });
    expect(await screen.findByText(/Googleドライブに保存しました/)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('保存中にほかの画面へ移っても保存は続き、右上のパネルで進み具合と結果を示す', async () => {
    const stream = controlledDriveStream();
    const { driveRequests } = stubDrive({ upToDate: false, replies: [stream.reply] });
    renderWithProviders(
      <Routes>
        <Route path="/reports/:id" element={<ReportPage />} />
        <Route path="/children/:id" element={<Link to="/reports/assessment-1">レポートに戻る</Link>} />
      </Routes>,
      { route: '/reports/assessment-1' },
    );
    await screen.findByRole('progressbar');
    // そのレポートの画面では帯で示すので、パネルには出さない。
    expect(screen.queryByRole('region', { name: 'はるとくん 第2回のレポートの保存' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'はるとくんのページへ' }));
    const panel = await screen.findByRole('region', { name: 'はるとくん 第2回のレポートの保存' });
    expect(panel).toHaveTextContent('Googleドライブに保存中');
    await act(async () => stream.send({ type: 'step', step: 'upload' }));
    expect(within(panel).getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Googleドライブに保存しています（3/3）');
    // 保存中は画面を閉じる前に確かめる（結果を見届けられないため）。
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    await act(async () => {
      stream.send({ type: 'done', drive: SAVED_DRIVE });
      stream.close();
    });
    expect(await within(panel).findByText('Googleドライブに保存しました')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'フォルダを開く' })).toHaveAttribute('href', 'https://drive.google.com/drive/folders/child-folder');
    const afterSaved = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterSaved);
    expect(afterSaved.defaultPrevented).toBe(false);

    // 戻ってきても送り直さない。
    fireEvent.click(screen.getByRole('link', { name: 'レポートに戻る' }));
    expect(await screen.findByText(/Googleドライブに保存しました/)).toBeInTheDocument();
    expect(driveRequests).toHaveLength(1);
  });

  it('保存中にパネルを閉じても保存は続き、失敗したらパネルで知らせ直す', async () => {
    const stream = controlledDriveStream();
    stubDrive({ upToDate: false, replies: [stream.reply] });
    renderWithProviders(
      <Routes>
        <Route path="/reports/:id" element={<ReportPage />} />
        <Route path="/children/:id" element={<p>子どもページ</p>} />
      </Routes>,
      { route: '/reports/assessment-1' },
    );
    await screen.findByRole('progressbar');
    fireEvent.click(screen.getByRole('link', { name: 'はるとくんのページへ' }));
    const panel = await screen.findByRole('region', { name: 'はるとくん 第2回のレポートの保存' });
    fireEvent.click(within(panel).getByRole('button', { name: '閉じる（保存は続きます）' }));
    expect(screen.queryByRole('region', { name: 'はるとくん 第2回のレポートの保存' })).not.toBeInTheDocument();

    await act(async () => {
      stream.send({ type: 'error', error: { code: 'internal', message: 'PDFを作成できませんでした。少し待ってからもう一度お試しください。' } });
      stream.close();
    });
    const failed = await screen.findByRole('region', { name: 'はるとくん 第2回のレポートの保存' });
    expect(failed).toHaveTextContent('Googleドライブに保存できませんでした');
    expect(within(failed).getByRole('link', { name: 'レポートを開いて保存し直す' })).toHaveAttribute('href', '/reports/assessment-1');
  });

  it('保存中にレポートを開き直しても、保存をもう1本始めない', async () => {
    const stream = controlledDriveStream();
    const { driveRequests } = stubDrive({ upToDate: false, replies: [stream.reply] });
    renderWithProviders(
      <Routes>
        <Route path="/reports/:id" element={<ReportPage />} />
        <Route path="/children/:id" element={<Link to="/reports/assessment-1">レポートに戻る</Link>} />
      </Routes>,
      { route: '/reports/assessment-1' },
    );
    await screen.findByRole('progressbar');
    await act(async () => stream.send({ type: 'step', step: 'renderCoach' }));
    fireEvent.click(screen.getByRole('link', { name: 'はるとくんのページへ' }));
    fireEvent.click(await screen.findByRole('link', { name: 'レポートに戻る' }));

    const progress = await screen.findByRole('progressbar');
    expect(progress).toHaveAttribute('aria-valuetext', 'コーチ向けのPDFを作っています（2/3）');
    expect(driveRequests).toHaveLength(1);
    await act(async () => {
      stream.send({ type: 'done', drive: SAVED_DRIVE });
      stream.close();
    });
    expect(await screen.findByText(/Googleドライブに保存しました/)).toBeInTheDocument();
  });

  it('Googleドライブに保存できなかったときは理由を示し、もう一度保存できる', async () => {
    const { driveRequests } = stubDrive({
      upToDate: false,
      replies: [{ lines: [
        { type: 'step', step: 'renderParent' },
        { type: 'step', step: 'renderCoach' },
        { type: 'step', step: 'upload' },
        { type: 'error', error: { code: 'internal', message: 'Googleドライブに保存できませんでした。少し待ってからもう一度お試しください。' } },
      ] }],
    });
    renderReportPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('少し待ってからもう一度お試しください。');
    fireEvent.click(within(alert).getByRole('button', { name: 'もう一度保存する' }));

    expect(await screen.findByText(/Googleドライブに保存しました/)).toBeInTheDocument();
    expect(driveRequests).toHaveLength(2);
  });

  it('最後の行が届かずに通信が切れたら、保存できなかったことを示す', async () => {
    stubDrive({ upToDate: false, replies: [{ lines: [{ type: 'step', step: 'renderParent' }] }] });
    renderReportPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('通信が途中で切れました。');
    expect(within(alert).getByRole('button', { name: 'もう一度保存する' })).toBeInTheDocument();
  });

  it('別の画面でレポートが更新されていたら、送り直さず読み込み直しを促す', async () => {
    stubDrive({ upToDate: false, replies: [{ status: 409, code: 'conflict', message: 'レポートが更新されたため、保存を取りやめました。画面を読み込み直してください。' }] });
    renderReportPage();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: '読み込み直す' })).toBeInTheDocument();
    expect(within(alert).queryByRole('button', { name: 'もう一度保存する' })).not.toBeInTheDocument();
  });

  it('Googleドライブに保存しない環境では、紙面の確認用にコーチ向けPDFを保存できる', async () => {
    const { fetchMock, click, savedFileNames } = stubPdfDownload();
    renderReportPage();

    fireEvent.click(await screen.findByRole('button', { name: 'コーチ向けPDF' }));

    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const [, init] = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/report/pdf'))!;
    const { html } = JSON.parse(String(init?.body)) as { html: string };
    expect(html).toContain('方針とメニューの方向性');
    expect(html).toContain('観察された様子・つまずき方');
    expect(html).toContain('はるとくんのスコア');
    // 画面だけの切れ目は入れず、見出しバーの小ラベルでコーチ用と分かるようにする。
    expect(html).not.toContain('ここからは本体');
    expect(html).toContain('コーチ用・保護者には渡さない');
    expect(html).toContain('<title>CR12345_のびしろ発見レポート_はるとくん_第2回_コーチ用</title>');
    expect(savedFileNames).toEqual(['CR12345_のびしろ発見レポート_はるとくん_第2回_コーチ用.pdf']);
    expect(screen.getByRole('button', { name: 'コーチ向けPDF' })).toBeEnabled();
  });

  it('PDFを作れなかったときは理由と再試行を通知する', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (isAppendixImage(input)) return appendixImageResponse();
      if (String(input).endsWith('/report/pdf')) {
        return new Response(JSON.stringify({ error: { code: 'internal', message: 'PDFを作成できませんでした。少し待ってからもう一度お試しください。' } }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ report, childId: 'child-1', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    renderReportPage();

    fireEvent.click(await screen.findByRole('button', { name: '保護者向けPDF' }));

    expect(await screen.findByText('PDFを作成できませんでした。少し待ってからもう一度お試しください。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'もう一度' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保護者向けPDF' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'コーチ向けPDF' })).toBeEnabled();
  });
});

interface DriveRequestBody {
  generatedAt: string;
  html: string;
}

const SAVED_DRIVE = {
  folderUrl: 'https://drive.google.com/drive/folders/child-folder',
  parentFileUrl: 'https://drive.google.com/file/d/parent-file/view',
  coachFileUrl: 'https://drive.google.com/file/d/coach-file/view',
  savedAt: '2026-10-11T05:32:00.000Z',
  upToDate: true,
};

/** 保存APIの応答。返し始める前の失敗（JSON）、まとめて返す途中経過（NDJSON）、テストから1行ずつ流す途中経過のどれか。 */
type DriveReply =
  | { status: number; code: string; message: string }
  | { lines: object[] }
  | { response: () => Response };

const SUCCESS_LINES = [
  { type: 'step', step: 'renderParent' },
  { type: 'step', step: 'renderCoach' },
  { type: 'step', step: 'upload' },
  { type: 'done', drive: SAVED_DRIVE },
];

function ndjsonResponse(body: BodyInit) {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
}

/** テストから1行ずつ流せる保存APIの応答。 */
function controlledDriveStream() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(current) {
      controller = current;
    },
  });
  return {
    reply: { response: () => ndjsonResponse(body) } satisfies DriveReply,
    send: (event: object) => controller!.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)),
    close: () => controller!.close(),
  };
}

/** Googleドライブへの保存APIを差し替える。replies に並べた応答を先に返し、尽きたら保存に成功させる。 */
function stubDrive({ upToDate, replies = [] }: { upToDate: boolean; replies?: DriveReply[] }) {
  const initial = upToDate ? SAVED_DRIVE : { folderUrl: null, parentFileUrl: null, coachFileUrl: null, savedAt: null, upToDate: false };
  const driveRequests: DriveRequestBody[] = [];
  const pending = [...replies];
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input, init) => {
    if (isAppendixImage(input)) return appendixImageResponse();
    if (String(input).endsWith('/report/drive')) {
      driveRequests.push(JSON.parse(String(init?.body)) as DriveRequestBody);
      const reply = pending.shift() ?? { lines: SUCCESS_LINES };
      if ('response' in reply) return reply.response();
      if ('lines' in reply) return ndjsonResponse(reply.lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
      return new Response(JSON.stringify({ error: { code: reply.code, message: reply.message } }), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ report, childId: '01K7A3B4C5D6E7F8G9HJKM7K3Q', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: initial, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, driveRequests };
}

function isAppendixImage(input: RequestInfo | URL) {
  return String(input).endsWith('.svg');
}

/** 付録の図の応答。jsdom の FileReader は Node の Response が返す Blob を受け付けないため、jsdom の Blob で返す。 */
function appendixImageResponse() {
  return { ok: true, blob: async () => new Blob(['<svg/>'], { type: 'image/svg+xml' }) } as Response;
}

function renderReportPage() {
  return renderWithProviders(<ReportPage />, { route: '/reports/assessment-1', path: '/reports/:id' });
}

/** PDF生成APIとファイル保存を差し替え、送ったHTMLと保存したファイル名を確かめられるようにする。 */
function stubPdfDownload() {
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async (input) => {
    if (isAppendixImage(input)) return appendixImageResponse();
    if (String(input).endsWith('/report/pdf')) {
      return new Response('%PDF-1.7', { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    }
    return new Response(JSON.stringify({ report, childId: '01K7A3B4C5D6E7F8G9HJKM7K3Q', memberNumber: 'CR12345', assessmentId: 'assessment-1', hasUnreportedChanges: false, readOnly: false, drive: null, access: 'member' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  // jsdom には Blob の URL 化がないため、差し替えた URL で受ける。
  const createObjectURL = vi.fn(() => 'blob:report');
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = createObjectURL;
    static override revokeObjectURL = vi.fn();
  });
  const savedFileNames: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    savedFileNames.push(this.download);
  });
  return { fetchMock, click, createObjectURL, savedFileNames };
}
