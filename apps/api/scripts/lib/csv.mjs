// 一括登録（docs/bulk-import.md）で、スプレッドシートから書き出した CSV を読む。
import { readFileSync } from 'node:fs';

import { StopError } from './maintenance-api.mjs';

/**
 * RFC 4180 の CSV を読む（ダブルクォートで囲んだ値の中のカンマ・改行・"" に対応）。
 * 1行ごとに、その行が始まる行番号（1始まり。表計算ソフトの行番号と同じ）を添える。空の行は落とす。
 */
export function parseCsv(text) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records = [];
  let cells = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  const endRecord = () => {
    cells.push(cell);
    if (cells.some((value) => value.trim() !== '')) records.push({ line: recordLine, cells });
    cells = [];
    cell = '';
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        if (char === '\n') line += 1;
        cell += char;
      }
    } else if (char === '"' && cell === '') {
      inQuotes = true;
    } else if (char === ',') {
      cells.push(cell);
      cell = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      cell += char;
    }
  }
  if (inQuotes) throw new StopError(`${recordLine}行目から始まる値のダブルクォート（"）が閉じていません。`);
  if (cell !== '' || cells.length > 0) endRecord();
  return records;
}

function headerKey(value) {
  return value.normalize('NFKC').replace(/\s/g, '');
}

/**
 * 1行目を列名として読み、`columns`（キー → { header, required }）の形にそろえる。
 * 列の並びは問わず、ほかの列があっても読み飛ばす（スプレッドシートのシートをそのまま書き出してよい）。
 */
export function readCsvTable(path, columns) {
  let text;
  try {
    // Excel で保存し直すと Shift_JIS になり、文字化けしたまま取り込まれるので、UTF-8 でなければ止める。
    text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  } catch (caught) {
    if (caught.code === 'ENOENT') throw new StopError(`${path} が見つかりません。`);
    if (caught instanceof TypeError) {
      throw new StopError(`${path} が UTF-8 ではありません。Google スプレッドシートの「ファイル → ダウンロード → カンマ区切り形式（.csv）」で書き出してください（Excel で保存し直すと文字コードが変わります）。`);
    }
    throw caught;
  }

  const [header, ...rows] = parseCsv(text);
  if (!header) throw new StopError(`${path} が空です。`);
  const indexOf = new Map(header.cells.map((name, index) => [headerKey(name), index]));
  const missing = Object.values(columns).filter((column) => column.required && !indexOf.has(headerKey(column.header)));
  if (missing.length > 0) {
    throw new StopError(`${path} の1行目に「${missing.map((column) => column.header).join('」「')}」の列がありません（列名は docs/bulk-import.md）。`);
  }
  return rows.map((row) => ({
    line: row.line,
    cells: Object.fromEntries(Object.entries(columns).map(([key, column]) => {
      const index = indexOf.get(headerKey(column.header));
      return [key, index === undefined ? '' : (row.cells[index] ?? '')];
    })),
  }));
}
