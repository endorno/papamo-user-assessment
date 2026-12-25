import { GoogleDriveError, type createGoogleSender } from '../services/google-drive';

type Send = ReturnType<typeof createGoogleSender>;

interface FakeTab {
  sheetId: number;
  rowCount: number;
  columnCount: number;
  cells: unknown[][];
  dateColumns: number[];
}

/**
 * テスト用の Googleスプレッドシート。実際の API と同じく、シートの大きさを超える書き込みは断り、
 * null のセルは前の値を残す。
 */
export class FakeSheets {
  readonly tabs = new Map<string, FakeTab>();
  readonly operations: string[] = [];
  readonly urls: string[] = [];
  failOn: string | null = null;

  /** 見出しをキーにした行の一覧。 */
  records(title: string): Record<string, unknown>[] {
    const [header = [], ...rows] = this.values(title);
    return rows.map((row) => Object.fromEntries(header.map((name, index) => [String(name), row[index] ?? ''])));
  }

  /** 中身のある行だけ。 */
  values(title: string): unknown[][] {
    return (this.tabs.get(title)?.cells ?? []).filter((row) => row?.some((cell) => cell !== '' && cell !== undefined));
  }

  send: Send = async (operation, url, init) => {
    this.operations.push(operation);
    this.urls.push(url);
    if (this.failOn === operation) throw new GoogleDriveError(operation, 403, 'PERMISSION_DENIED');
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    if (pathname.endsWith(':batchUpdate')) return this.batchUpdate(body.requests as Record<string, never>[]);
    const range = /\/values\/(.+?)(:clear)?$/.exec(pathname);
    if (!range) {
      return Response.json({
        sheets: [...this.tabs].map(([title, { sheetId, rowCount, columnCount }]) => (
          { properties: { sheetId, title, gridProperties: { rowCount, columnCount } } }
        )),
      });
    }
    const parsed = /^'(.+)'!A(\d+):([A-Z]+)(\d+)$/.exec(decodeURIComponent(range[1]!))!;
    const tab = this.tabs.get(parsed[1]!)!;
    const [from, to] = [Number(parsed[2]), Number(parsed[4])];
    if (to > tab.rowCount) throw new GoogleDriveError(operation, 400, 'INVALID_ARGUMENT');
    if (range[2]) {
      for (let row = from - 1; row < to; row += 1) tab.cells[row] = [];
    } else {
      (body.values as unknown[][]).forEach((row, offset) => {
        if (row.length > tab.columnCount) throw new GoogleDriveError(operation, 400, 'INVALID_ARGUMENT');
        const before = tab.cells[from - 1 + offset] ?? [];
        tab.cells[from - 1 + offset] = row.map((cell, index) => cell ?? before[index]);
      });
    }
    return Response.json({});
  };

  private batchUpdate(requests: Record<string, never>[]) {
    const byId = (id: number) => [...this.tabs.values()].find((tab) => tab.sheetId === id)!;
    const replies = requests.map((request) => {
      const { addSheet, appendDimension, repeatCell } = request as unknown as {
        addSheet?: { properties: { title: string; gridProperties: { rowCount: number; columnCount: number } } };
        appendDimension?: { sheetId: number; dimension: 'ROWS' | 'COLUMNS'; length: number };
        repeatCell?: { range: { sheetId: number; startColumnIndex?: number }; fields: string };
      };
      if (addSheet) {
        const sheetId = this.tabs.size + 1;
        const { title, gridProperties } = addSheet.properties;
        this.tabs.set(title, { sheetId, ...gridProperties, cells: [], dateColumns: [] });
        return { addSheet: { properties: { sheetId } } };
      }
      if (appendDimension) {
        const tab = byId(appendDimension.sheetId);
        if (appendDimension.dimension === 'ROWS') tab.rowCount += appendDimension.length;
        else tab.columnCount += appendDimension.length;
      }
      if (repeatCell?.fields === 'userEnteredFormat.numberFormat') {
        byId(repeatCell.range.sheetId).dateColumns.push(repeatCell.range.startColumnIndex!);
      }
      return {};
    });
    return Response.json({ replies });
  }
}
