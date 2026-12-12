import { parseAmount } from './money.js';
import { isLiability } from './summary.js';
import {
  ASSET_CATEGORIES,
  CATEGORY_LABELS,
  COUNTRIES,
  CURRENCIES,
  OWNERSHIP_TYPES,
  type Asset,
  type AssetCategory,
  type AssetInput,
  type Country,
  type Currency,
  type OwnershipType,
} from './types.js';
import { validateAsset } from './validation.js';

/**
 * Importing assets and debts from a spreadsheet saved as CSV.
 *
 * Why CSV and not .xlsx: every spreadsheet app (Excel, Google Sheets, Numbers, LibreOffice) can save
 * CSV, and reading it needs no dependencies. Reading .xlsx would mean unzipping and parsing XML by hand.
 *
 * The flow is always preview first, then commit. Both run the same checks here, and the commit is
 * all-or-nothing: if any row has a problem, nothing is imported.
 */

/** More rows than anyone needs for a personal register, and a cap on how much work one request can cause. */
export const IMPORT_MAX_ROWS = 500;

export type ImportColumnKey =
  | 'name' | 'category' | 'country' | 'currency' | 'value' | 'valuedOn' | 'institution' | 'ownership'
  | 'ownershipPercent' | 'coOwners' | 'reference' | 'address' | 'securedAgainst' | 'beneficiaries'
  | 'howToClaim' | 'notes' | 'status' | 'lastReviewedOn';

export interface ImportColumn {
  key: ImportColumnKey;
  /** The heading in the template, and the name used in error messages. */
  header: string;
  required: boolean;
  /** What to put in it. Shown on the import screen. */
  help: string;
  /** Other headings that mean the same column (compared without case, spaces or punctuation). */
  aliases?: string[];
}

export const IMPORT_COLUMNS: readonly ImportColumn[] = [
  { key: 'name', header: 'Name', required: true, help: 'Something your family will recognise. Must be unique.' },
  { key: 'category', header: 'Type', required: true, aliases: ['category'], help: `One of: ${ASSET_CATEGORIES.map((c) => CATEGORY_LABELS[c]).join(', ')}.` },
  { key: 'country', header: 'Country', required: true, help: 'US, UK or CO (or United States, United Kingdom, Colombia).' },
  { key: 'currency', header: 'Currency', required: false, help: "USD, GBP or COP. Leave blank for the country's own currency." },
  { key: 'value', header: 'Value', required: true, aliases: ['amount', 'current value'], help: 'e.g. 1,234.56. For debts, the amount still owed (no minus sign).' },
  { key: 'valuedOn', header: 'Value checked on', required: false, aliases: ['valued on', 'value date'], help: 'YYYY-MM-DD. Blank means today.' },
  { key: 'institution', header: 'Institution', required: false, help: 'Bank, pension provider, insurer or registry.' },
  { key: 'ownership', header: 'Ownership', required: false, help: 'Sole, Joint, Trust or Company. Blank means Sole.' },
  { key: 'ownershipPercent', header: 'Your share %', required: false, aliases: ['your share', 'share', 'ownership percent'], help: 'e.g. 50. Blank means 100 for sole ownership.' },
  { key: 'coOwners', header: 'Co-owners', required: false, help: 'Needed for Joint and Trust.' },
  { key: 'reference', header: 'Reference', required: false, aliases: ['last 4 digits'], help: 'Last 4 digits only, e.g. "ending 4821". Never the full number.' },
  { key: 'address', header: 'Address', required: false, help: 'For property, vehicles and businesses.' },
  { key: 'securedAgainst', header: 'Secured against', required: false, help: 'For a mortgage or loan: the exact name of the property it is secured on, already in Kinfolio or in this file.' },
  { key: 'beneficiaries', header: 'Beneficiaries', required: false, help: 'Who is named to receive this, if anyone.' },
  { key: 'howToClaim', header: 'How to claim', required: false, help: 'Written for your family: who to call, what they need.' },
  { key: 'notes', header: 'Notes', required: false, help: '' },
  { key: 'status', header: 'Status', required: false, help: 'Active or Closed. Blank means Active.' },
  { key: 'lastReviewedOn', header: 'Last reviewed on', required: false, aliases: ['last reviewed'], help: 'YYYY-MM-DD. Blank means today.' },
];

const COLUMN_BY_KEY = new Map(IMPORT_COLUMNS.map((c) => [c.key, c]));

/** Which column to blame when a rule on an asset field fails. */
const FIELD_TO_COLUMN: Partial<Record<keyof AssetInput, ImportColumnKey>> = {
  valueMinor: 'value',
  securedAgainstId: 'securedAgainst',
};

// ─── CSV ──────────────────────────────────────────────────────────────────────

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
  return /[",\r\n]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ─── Template ─────────────────────────────────────────────────────────────────

/**
 * The downloadable template: the headings, then example rows. Rows whose Name starts with "#" are
 * skipped on import, so the examples can stay in the file. Every example is fictional.
 */
export function buildTemplateCsv(): string {
  const example = (values: Partial<Record<ImportColumnKey, string>>) => IMPORT_COLUMNS.map((c) => values[c.key] ?? '');
  return toCsv([
    IMPORT_COLUMNS.map((c) => c.header),
    example({
      name: '# Rows whose Name starts with # are skipped. Replace these examples with one row per item.',
    }),
    example({
      name: '# Example: Everyday checking', category: 'Bank account', country: 'US', currency: 'USD', value: '4,250.00',
      valuedOn: '2026-11-30', institution: 'Example Bank', reference: 'ending 1234',
      howToClaim: 'Call the bank with the death certificate.', lastReviewedOn: '2026-11-30',
    }),
    example({
      name: '# Example: Family home', category: 'Property', country: 'UK', value: '250,000', ownership: 'Joint',
      ownershipPercent: '50', coOwners: 'Spouse', address: '1 Example Street',
    }),
    example({
      name: '# Example: Family home mortgage', category: 'Mortgage', country: 'UK', value: '120,000',
      institution: 'Example Building Society', securedAgainst: '# Example: Family home',
    }),
  ]);
}

export const TEMPLATE_FILE_NAME = 'kinfolio-assets-template.csv';

// ─── Rows → assets ────────────────────────────────────────────────────────────

/** "Your share %" → "yourshare". Headings match whatever the case, spacing or punctuation. */
export function normaliseHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_LOOKUP = new Map<string, ImportColumnKey>();
for (const c of IMPORT_COLUMNS) {
  for (const h of [c.header, c.key, ...(c.aliases ?? [])]) HEADER_LOOKUP.set(normaliseHeader(h), c.key);
}

const lookupKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

const CATEGORY_LOOKUP = new Map<string, AssetCategory>();
for (const c of ASSET_CATEGORIES) {
  CATEGORY_LOOKUP.set(lookupKey(c), c);
  CATEGORY_LOOKUP.set(lookupKey(CATEGORY_LABELS[c]), c);
}
CATEGORY_LOOKUP.set('insurance', 'insurance');

const COUNTRY_LOOKUP = new Map<string, Country>([
  ['us', 'US'], ['usa', 'US'], ['united states', 'US'], ['united states of america', 'US'],
  ['uk', 'UK'], ['gb', 'UK'], ['united kingdom', 'UK'], ['great britain', 'UK'],
  ['co', 'CO'], ['colombia', 'CO'],
]);

const LOCAL_CURRENCY: Record<Country, Currency> = { US: 'USD', UK: 'GBP', CO: 'COP' };

/** A link from a debt to what it's secured on: an item already in the vault, or another row of the file. */
export type SecuredAgainst = { existingId: string } | { row: number } | null;

export interface ImportRow {
  /** The row number, as a spreadsheet shows it (the heading row is row 1). */
  row: number;
  /** The row's values as typed, by column, for showing in the preview. */
  values: Partial<Record<ImportColumnKey, string>>;
  /** The item that will be created, or null if the row has problems. */
  item: AssetInput | null;
  securedAgainst: SecuredAgainst;
  /** Every problem with the row, each naming its column. */
  errors: { column: string; message: string }[];
}

export interface ImportPreview {
  /** Problems with the file as a whole. When there are any, rows is empty. */
  fileErrors: string[];
  /** Headings that aren't Kinfolio columns. Their values are ignored. */
  ignoredColumns: string[];
  rows: ImportRow[];
  validCount: number;
  errorCount: number;
}

type ExistingAsset = Pick<Asset, 'id' | 'name' | 'category'>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(raw: string, today: string): { value: string } | { error: string } {
  if (raw === '') return { value: today };
  if (ISO_DATE.test(raw)) return { value: raw };
  const hint = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(raw)
    ? ' Your spreadsheet app may have changed it to your local format.'
    : '';
  return { error: `Use the date format YYYY-MM-DD, e.g. 2026-11-30.${hint}` };
}

/** Check one data row and turn it into an asset. Links between rows are checked afterwards. */
function readRow(
  cellsByKey: Partial<Record<ImportColumnKey, string>>,
  today: string,
): { item: AssetInput; errors: Partial<Record<ImportColumnKey, string>> } {
  const get = (key: ImportColumnKey) => (cellsByKey[key] ?? '').trim();
  const errors: Partial<Record<ImportColumnKey, string>> = {};

  const categoryRaw = get('category');
  const category = CATEGORY_LOOKUP.get(lookupKey(categoryRaw));
  if (!category) errors.category = categoryRaw ? `"${categoryRaw}" isn't a type Kinfolio knows. ${COLUMN_BY_KEY.get('category')!.help}` : 'Type is required';

  const countryRaw = get('country');
  const country = COUNTRY_LOOKUP.get(lookupKey(countryRaw));
  if (!country) errors.country = countryRaw ? `"${countryRaw}" isn't supported. Use US, UK or CO.` : 'Country is required';

  const currencyRaw = get('currency').toUpperCase();
  let currency: Currency | undefined;
  if (currencyRaw === '') currency = country ? LOCAL_CURRENCY[country] : undefined;
  else if ((CURRENCIES as readonly string[]).includes(currencyRaw)) currency = currencyRaw as Currency;
  else errors.currency = `"${get('currency')}" isn't supported. Use USD, GBP or COP.`;

  const valueRaw = get('value');
  const valueMinor = valueRaw === '' ? null : parseAmount(valueRaw);
  if (valueRaw === '') errors.value = 'Value is required';
  else if (valueMinor === null) {
    errors.value = /^\(.*\)$|^-|^-?\D*-/.test(valueRaw)
      ? 'Enter debts as a positive amount owed, without a minus sign'
      : 'Enter an amount like 1,234.56';
  }

  const ownershipRaw = get('ownership').toLowerCase();
  let ownership: OwnershipType | undefined;
  if (ownershipRaw === '') ownership = 'sole';
  else if ((OWNERSHIP_TYPES as readonly string[]).includes(ownershipRaw)) ownership = ownershipRaw as OwnershipType;
  else errors.ownership = `"${get('ownership')}" isn't an ownership type. Use Sole, Joint, Trust or Company.`;

  const shareRaw = get('ownershipPercent').replace(/\s*%$/, '');
  let ownershipPercent = NaN;
  if (shareRaw === '') {
    if (ownership === 'sole' || ownership === undefined) ownershipPercent = 100;
    else errors.ownershipPercent = `Enter your share for ${ownership} ownership, e.g. 50`;
  } else if (/^\d+(\.\d+)?$/.test(shareRaw)) ownershipPercent = Number(shareRaw);
  else errors.ownershipPercent = 'Enter your share as a number, e.g. 50';

  const statusRaw = get('status').toLowerCase();
  let status: AssetInput['status'] = 'active';
  if (statusRaw === 'closed') status = 'closed';
  else if (statusRaw !== '' && statusRaw !== 'active') errors.status = 'Use Active or Closed';

  const dates: Record<'valuedOn' | 'lastReviewedOn', string> = { valuedOn: '', lastReviewedOn: '' };
  for (const key of ['valuedOn', 'lastReviewedOn'] as const) {
    const parsed = parseDate(get(key), today);
    if ('error' in parsed) errors[key] = parsed.error;
    else dates[key] = parsed.value;
  }

  const item: AssetInput = {
    name: get('name'),
    category: category ?? ('' as AssetCategory),
    country: country ?? ('' as Country),
    institution: get('institution'),
    currency: currency ?? ('' as Currency),
    valueMinor: valueMinor ?? NaN,
    valuedOn: dates.valuedOn,
    ownership: ownership ?? ('' as OwnershipType),
    ownershipPercent,
    coOwners: get('coOwners'),
    reference: get('reference'),
    address: get('address'),
    beneficiaries: get('beneficiaries'),
    howToClaim: get('howToClaim'),
    contactIds: [],
    documentIds: [],
    securedAgainstId: null,
    notes: get('notes'),
    status,
    lastReviewedOn: dates.lastReviewedOn,
  };

  // The same rules as the Add item form. Where the row itself couldn't be read, that message wins.
  for (const [field, message] of Object.entries(validateAsset(item, today))) {
    const key = (FIELD_TO_COLUMN[field as keyof AssetInput] ?? field) as ImportColumnKey;
    if (COLUMN_BY_KEY.has(key) && !errors[key]) errors[key] = message;
  }
  // A blank currency follows the country, so when the country is wrong, that's the only problem to report.
  if (currencyRaw === '' && !country) delete errors.currency;
  return { item, errors };
}

const nameKey = (name: string) => name.trim().toLowerCase();

/**
 * Read a CSV file and check every row against the vault as it is now. Nothing is changed.
 * `existing` is the vault's current assets, so names can be checked for duplicates and debts can be
 * linked to what they're secured on.
 */
export function previewImport(csv: string, existing: readonly ExistingAsset[], today: string): ImportPreview {
  const empty = (fileErrors: string[], ignoredColumns: string[] = []): ImportPreview =>
    ({ fileErrors, ignoredColumns, rows: [], validCount: 0, errorCount: 0 });

  let records: CsvRecord[];
  try {
    records = parseCsv(csv);
  } catch (err) {
    if (err instanceof CsvError) return empty([`The file couldn't be read: ${err.message}.`]);
    throw err;
  }
  const isBlank = (r: CsvRecord) => r.cells.every((c) => c.trim() === '');
  const nonBlank = records.filter((r) => !isBlank(r));
  if (nonBlank.length === 0) return empty(['The file is empty. Start from the template.']);

  // Headings
  const [header, ...dataRecords] = nonBlank;
  const columnIndex = new Map<ImportColumnKey, number>();
  const ignoredColumns: string[] = [];
  const fileErrors: string[] = [];
  header.cells.forEach((raw, index) => {
    const heading = raw.trim();
    if (heading === '') return;
    const key = HEADER_LOOKUP.get(normaliseHeader(heading));
    if (!key) ignoredColumns.push(heading);
    else if (columnIndex.has(key)) fileErrors.push(`The column "${COLUMN_BY_KEY.get(key)!.header}" appears more than once.`);
    else columnIndex.set(key, index);
  });
  const missing = IMPORT_COLUMNS.filter((c) => c.required && !columnIndex.has(c.key)).map((c) => `"${c.header}"`);
  if (missing.length) {
    fileErrors.push(`The file is missing the ${missing.length === 1 ? 'column' : 'columns'} ${missing.join(', ')}. Start from the template, or check the first row holds the headings.`);
  }
  if (fileErrors.length) return empty(fileErrors, ignoredColumns);

  // "#" rows are comments, such as the template's examples.
  const rowsToRead = dataRecords.filter((r) => !(r.cells[columnIndex.get('name')!] ?? '').trim().startsWith('#'));
  if (rowsToRead.length === 0) return empty(['There are no rows to import. Add one row per item under the headings.'], ignoredColumns);
  if (rowsToRead.length > IMPORT_MAX_ROWS) {
    return empty([`The file has ${rowsToRead.length} rows. Import at most ${IMPORT_MAX_ROWS} at a time.`], ignoredColumns);
  }

  const rows: (ImportRow & { rowErrors: Partial<Record<ImportColumnKey, string>> })[] = rowsToRead.map((record) => {
    const values: Partial<Record<ImportColumnKey, string>> = {};
    for (const [key, index] of columnIndex) values[key] = (record.cells[index] ?? '').trim();
    const extra = record.cells.length > header.cells.length && record.cells.slice(header.cells.length).some((c) => c.trim() !== '');
    const { item, errors } = readRow(values, today);
    if (extra && !Object.keys(errors).length) {
      errors.name = 'This row has more values than there are headings. Check for a stray separator.';
    }
    return { row: record.row, values, item, securedAgainst: null, errors: [], rowErrors: errors };
  });

  // Names must be unique, in the file and in the vault, so importing the same file twice can't double everything.
  const existingByName = new Map<string, ExistingAsset[]>();
  for (const a of existing) existingByName.set(nameKey(a.name), [...(existingByName.get(nameKey(a.name)) ?? []), a]);
  const firstRowByName = new Map<string, number>();
  for (const row of rows) {
    const key = nameKey(row.item!.name);
    if (!key || row.rowErrors.name) continue;
    if (existingByName.has(key)) {
      row.rowErrors.name = `An item called "${row.item!.name}" is already in Kinfolio. Rename this row, or remove it if it's the same item.`;
    } else if (firstRowByName.has(key)) {
      row.rowErrors.name = `Row ${firstRowByName.get(key)} has the same name. Each item needs its own name.`;
    } else firstRowByName.set(key, row.row);
  }

  // Debts can name what they're secured on: an item already in Kinfolio or another row of this file.
  const rowByName = new Map(rows.map((r) => [nameKey(r.item!.name), r]));
  for (const row of rows) {
    const target = (row.values.securedAgainst ?? '').trim();
    if (!target) continue;
    if (!row.item!.category || !isLiability(row.item!.category)) {
      if (row.item!.category) row.rowErrors.securedAgainst = 'Only a mortgage, loan or credit card can be secured against something';
      continue;
    }
    if (nameKey(target) === nameKey(row.item!.name)) {
      row.rowErrors.securedAgainst = 'An item cannot be secured against itself';
      continue;
    }
    const inVault = existingByName.get(nameKey(target)) ?? [];
    const inFile = rowByName.get(nameKey(target));
    const matches: { category: AssetCategory | ''; link: SecuredAgainst }[] = [
      ...inVault.map((a) => ({ category: a.category, link: { existingId: a.id } })),
      ...(inFile ? [{ category: inFile.item!.category, link: { row: inFile.row } }] : []),
    ];
    if (matches.length === 0) {
      row.rowErrors.securedAgainst = `There's no item called "${target}" in Kinfolio or in this file`;
    } else if (matches.length > 1) {
      row.rowErrors.securedAgainst = `More than one item is called "${target}"`;
    } else if (matches[0].category && isLiability(matches[0].category)) {
      row.rowErrors.securedAgainst = `"${target}" is a debt. Name the property or asset it's secured on.`;
    } else row.securedAgainst = matches[0].link;
  }

  const result: ImportRow[] = rows.map(({ rowErrors, ...row }) => {
    const errors = IMPORT_COLUMNS.filter((c) => rowErrors[c.key]).map((c) => ({ column: c.header, message: rowErrors[c.key]! }));
    return { ...row, errors, item: errors.length ? null : row.item, securedAgainst: errors.length ? null : row.securedAgainst };
  });
  const errorCount = result.filter((r) => r.errors.length).length;
  return { fileErrors: [], ignoredColumns, rows: result, validCount: result.length - errorCount, errorCount };
}

/**
 * Turn a clean preview into the assets to save, with new ids. Links to other rows of the file become
 * links to those rows' new ids. Throws if the preview has any problem: an import is all-or-nothing.
 */
export function planImport(preview: ImportPreview, newId: () => string): (AssetInput & { id: string })[] {
  if (preview.fileErrors.length || preview.errorCount || preview.rows.length === 0) {
    throw new Error('Only a preview with no problems can be imported');
  }
  const idByRow = new Map(preview.rows.map((r) => [r.row, newId()]));
  return preview.rows.map((row) => {
    const link = row.securedAgainst;
    const securedAgainstId = link === null ? null : 'existingId' in link ? link.existingId : idByRow.get(link.row)!;
    return { id: idByRow.get(row.row)!, ...row.item!, securedAgainstId };
  });
}
