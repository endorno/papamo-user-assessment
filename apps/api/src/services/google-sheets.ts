import type { createGoogleSender } from './google-drive';

/*
 * Googleスプレッドシートの1枚のタブを、上から順に丸ごと書き直す。
 * 先に消してから書くと、途中で失敗したときにシートが空になり、集計用のタブも崩れるため、
 * 前の内容に上書きしてから、余った行だけを消す（タブも行も削除しない）。
 */

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
// 1回の送信は2MBまでが目安（Sheets API の推奨）。いちばん長い行でも収まり、書き込みの回数の上限（1分60回）にも余裕がある行数。
const ROWS_PER_WRITE = 1000;
// 日付は日付型の値（1899-12-30 からの日数）で入れる。文字列だと、月ごとの集計や期間の絞り込みができないため。
const SHEETS_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 24 * 60 * 60 * 1000;

export type Cell = string | number | null;
type Send = ReturnType<typeof createGoogleSender>;

interface SheetTab {
  sheetId: number;
  title: string;
  rowCount: number;
  columnCount: number;
}

export interface TabWriter {
  append(rows: Cell[][]): Promise<void>;
  /** 残りを送り、前回より減った分の行を消す。 */
  finish(): Promise<void>;
}

export interface SpreadsheetClient {
  /** タブを開く（無ければ作る）。1行目は見出しにして固定し、dateColumns（0始まり）は日付の表示にする。 */
  openTab(title: string, header: string[], dateColumns?: number[]): Promise<TabWriter>;
}

/** YYYY-MM-DD をスプレッドシートの日付の値にする。 */
export function sheetDate(date: string): number {
  return (Date.parse(`${date}T00:00:00Z`) - SHEETS_EPOCH) / DAY_MS;
}

/** 0 → A、26 → AA。 */
function columnName(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

export function createSpreadsheetClient(send: Send, spreadsheetId: string): SpreadsheetClient {
  const base = `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}`;
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  async function findTab(title: string): Promise<SheetTab | null> {
    const fields = 'sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))';
    const response = await send('sheets_get', `${base}?fields=${encodeURIComponent(fields)}`, {});
    const body = (await response?.json()) as {
      sheets?: { properties: { sheetId: number; title: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
    };
    const found = body.sheets?.find(({ properties }) => properties.title === title)?.properties;
    return found
      ? {
          sheetId: found.sheetId,
          title,
          rowCount: found.gridProperties?.rowCount ?? 0,
          columnCount: found.gridProperties?.columnCount ?? 0,
        }
      : null;
  }

  const batchUpdate = (operation: string, requests: unknown[]) => send(operation, `${base}:batchUpdate`, json('POST', { requests }));

  async function addTab(title: string, columnCount: number): Promise<SheetTab> {
    const rowCount = ROWS_PER_WRITE;
    const response = await batchUpdate('sheets_add_tab', [
      { addSheet: { properties: { title, gridProperties: { rowCount, columnCount } } } },
    ]);
    const body = (await response?.json()) as { replies: { addSheet: { properties: { sheetId: number } } }[] };
    const sheetId = body.replies[0]!.addSheet.properties.sheetId;
    return { sheetId, title, rowCount, columnCount };
  }

  return {
    async openTab(title, header, dateColumns = []) {
      const existing = await findTab(title);
      const tab = existing ?? await addTab(title, header.length);
      const lastColumn = columnName(header.length - 1);
      const range = (from: number, to: number) => encodeURIComponent(`'${title}'!A${from}:${lastColumn}${to}`);

      const missingColumns = header.length - tab.columnCount;
      await batchUpdate('sheets_format', [
        ...(missingColumns > 0
          ? [{ appendDimension: { sheetId: tab.sheetId, dimension: 'COLUMNS', length: missingColumns } }]
          : []),
        {
          updateSheetProperties: {
            properties: { sheetId: tab.sheetId, gridProperties: { frozenRowCount: 1 } },
            fields: 'gridProperties.frozenRowCount',
          },
        },
        {
          repeatCell: {
            range: { sheetId: tab.sheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: 'userEnteredFormat.textFormat.bold',
          },
        },
      ]);

      let pending: Cell[][] = [header];
      let written = 0;

      async function flush() {
        const rows = pending;
        pending = [];
        if (rows.length === 0) return;
        const last = written + rows.length;
        if (last > tab.rowCount) {
          await batchUpdate('sheets_add_rows', [
            { appendDimension: { sheetId: tab.sheetId, dimension: 'ROWS', length: last - tab.rowCount } },
          ]);
          tab.rowCount = last;
        }
        // RAW：入力された文言が「=」で始まっていても、数式として動かさない。null は前の値が残るので空文字にする。
        await send(
          'sheets_write',
          `${base}/values/${range(written + 1, last)}?valueInputOption=RAW`,
          json('PUT', { values: rows.map((row) => row.map((cell) => cell ?? '')) }),
        );
        written = last;
      }

      return {
        async append(rows) {
          for (const row of rows) {
            pending.push(row);
            if (pending.length >= ROWS_PER_WRITE) await flush();
          }
        },
        async finish() {
          await flush();
          if (written < tab.rowCount) {
            await send('sheets_clear', `${base}/values/${range(written + 1, tab.rowCount)}:clear`, json('POST', {}));
          }
          // 日付の表示は、行を足し終えてから列全体に付ける。
          if (dateColumns.length > 0) {
            await batchUpdate('sheets_format', dateColumns.map((column) => ({
              repeatCell: {
                range: { sheetId: tab.sheetId, startRowIndex: 1, startColumnIndex: column, endColumnIndex: column + 1 },
                cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
                fields: 'userEnteredFormat.numberFormat',
              },
            })));
          }
        },
      };
    },
  };
}
