/**
 * Reading and writing CSV, the format every spreadsheet app can save. Node built-ins only.
 */

export class CsvError extends Error {
  constructor(message: string, readonly row: number) {
    super(message);
  }
}

export interface CsvRecord {
  /**
   * The record's row number (1-based), as a spreadsheet shows it. Blank lines count as rows; a value
   * with line breaks inside it doesn't add any. So it's the number people see next to the row.
   */
  row: number;
  cells: string[];
}

/**
 * Guess the separator from the header line. Excel in many European and Latin American locales
 * (Colombia included) saves "CSV" with semicolons, because the comma is the decimal separator there.
 */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const firstLine = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const counts = ([',', ';', '\t'] as const).map((d) => [d, firstLine.split(d).length - 1] as const);
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best[1] > 0 ? best[0] : ',';
}

/** Parse CSV as RFC 4180 describes it: quoted fields may hold separators, line breaks and doubled quotes. */
export function parseCsv(input: string): CsvRecord[] {
  const text = input.replace(/^﻿/, ''); // Excel's "CSV UTF-8" starts with a byte-order mark
  const delimiter = detectDelimiter(text);
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;

  const endCell = () => {
    cells.push(cell);
    cell = '';
  };
  const endRecord = () => {
    endCell();
    records.push({ row: records.length + 1, cells });
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') inQuotes = true;
    else if (ch === delimiter) endCell();
    else if (ch === '\r' && text[i + 1] === '\n') continue;
    else if (ch === '\n' || ch === '\r') endRecord();
    else cell += ch;
  }
  if (inQuotes) {
    const row = records.length + 1;
    throw new CsvError(`a quoted value in row ${row} is never closed (check for a stray " character)`, row);
  }
  if (cell !== '' || cells.length > 0) endRecord();
  return records;
}

/** Quote a value for CSV only when it needs it. */
function csvCell(value: string): string {
  return /[",;\r\n]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
