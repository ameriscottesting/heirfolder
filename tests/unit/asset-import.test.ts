import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  buildTemplateCsv,
  CsvError,
  detectDelimiter,
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  parseCsv,
  planImport,
  previewImport,
  type ImportColumnKey,
} from '../../src/shared/asset-import';
import { buildImportCsv, buildImportRow, type ImportRowValues } from '../data/factories';

const TODAY = '2026-12-01';
const fixture = (name: string) => readFileSync(new URL(`../data/import/${name}`, import.meta.url), 'utf8');

/** Items already in the vault, for duplicate and "secured against" checks. */
const EXISTING = [
  { id: 'existing-flat', name: 'Manchester flat', category: 'property' as const },
  { id: 'existing-mortgage', name: 'Manchester flat mortgage', category: 'mortgage' as const },
  { id: 'twin-1', name: 'Twin', category: 'property' as const },
  { id: 'twin-2', name: 'twin', category: 'vehicle' as const },
];

const previewRows = (rows: ImportRowValues[], existing = EXISTING) => previewImport(buildImportCsv(rows), existing, TODAY);
const onlyRow = (values: ImportRowValues) => {
  const preview = previewRows([values]);
  assert.deepEqual(preview.fileErrors, []);
  assert.equal(preview.rows.length, 1);
  return preview.rows[0];
};

describe('parseCsv', () => {
  const cases: { name: string; input: string; expected: string[][] }[] = [
    { name: 'plain commas', input: 'a,b,c\n1,2,3\n', expected: [['a', 'b', 'c'], ['1', '2', '3']] },
    { name: 'Windows line endings', input: 'a,b\r\n1,2\r\n', expected: [['a', 'b'], ['1', '2']] },
    { name: 'no newline at the end', input: 'a,b\n1,2', expected: [['a', 'b'], ['1', '2']] },
    { name: 'quoted separator', input: 'a,b\n"1,000.00",x\n', expected: [['a', 'b'], ['1,000.00', 'x']] },
    { name: 'doubled quotes', input: 'a\n"say ""hi"""\n', expected: [['a'], ['say "hi"']] },
    { name: 'line break inside quotes', input: 'a,b\n"line 1\nline 2",x\n', expected: [['a', 'b'], ['line 1\nline 2', 'x']] },
    { name: 'empty cells', input: 'a,b,c\n,,\n', expected: [['a', 'b', 'c'], ['', '', '']] },
    { name: 'byte-order mark from Excel', input: '﻿a,b\n1,2\n', expected: [['a', 'b'], ['1', '2']] },
    { name: 'semicolons (Excel in Colombia or Europe)', input: 'a;b\n1,5;x\n', expected: [['a', 'b'], ['1,5', 'x']] },
    { name: 'tabs (copied from a spreadsheet)', input: 'a\tb\n1\t2\n', expected: [['a', 'b'], ['1', '2']] },
    { name: 'old Mac line endings', input: 'a,b\r1,2\r', expected: [['a', 'b'], ['1', '2']] },
  ];
  for (const { name, input, expected } of cases) {
    test(name, () => assert.deepEqual(parseCsv(input).map((r) => r.cells), expected));
  }

  test('numbers rows as a spreadsheet does: blank lines count, line breaks inside a value do not', () => {
    const rows = parseCsv('h\n"two\nlines"\n\nfour\n');
    assert.deepEqual(rows.map((r) => [r.row, r.cells[0]]), [[1, 'h'], [2, 'two\nlines'], [3, ''], [4, 'four']]);
  });

  test('an unclosed quote is an error that names the row', () => {
    assert.throws(() => parseCsv('a,b\n1,2\n"oops,3\n'), (err: unknown) => err instanceof CsvError && err.row === 3);
  });

  test('picks the separator used most in the heading row, ignoring quoted text', () => {
    assert.equal(detectDelimiter('"a,b";c;d\n'), ';');
    assert.equal(detectDelimiter('a,b,c'), ',');
    assert.equal(detectDelimiter('single'), ',');
  });
});

describe('template', () => {
  const template = buildTemplateCsv();

  test('has every column, in order, under its template heading', () => {
    assert.deepEqual(parseCsv(template)[0].cells, IMPORT_COLUMNS.map((c) => c.header));
  });

  test('imports nothing as downloaded: every example row is skipped', () => {
    const preview = previewImport(template, [], TODAY);
    assert.deepEqual(preview.fileErrors, ['There are no rows to import. Add one row per item under the headings.']);
  });

  test('its examples are valid once the "#" is removed, including the mortgage linked to the home', () => {
    const uncommented = template.replace(/# Example: /g, '').split('\r\n').filter((l) => !l.startsWith('"# Rows')).join('\r\n');
    const preview = previewImport(uncommented, [], TODAY);
    assert.equal(preview.errorCount, 0, JSON.stringify(preview.rows.map((r) => r.errors)));
    assert.deepEqual(preview.rows.map((r) => r.item?.name), ['Everyday checking', 'Family home', 'Family home mortgage']);
    const [, home, mortgage] = preview.rows;
    assert.deepEqual(mortgage.securedAgainst, { row: home.row });
  });
});

describe('previewImport: reading a row', () => {
  test('a complete row becomes the same asset the Add item form would make', () => {
    const row = onlyRow(buildImportRow({
      name: 'Joint savings', category: 'Savings', country: 'UK', currency: 'GBP', value: '£12,345.67', valuedOn: '2026-11-15',
      ownership: 'Joint', ownershipPercent: '50%', coOwners: 'Spouse', reference: 'ending 9876', address: '',
      beneficiaries: 'Spouse', howToClaim: 'Call the bank.', notes: 'Fictional', status: 'Closed', lastReviewedOn: '2026-11-16',
    }));
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.item, {
      name: 'Joint savings', category: 'savings', country: 'UK', institution: 'Test Bank', currency: 'GBP',
      valueMinor: 1_234_567, valuedOn: '2026-11-15', ownership: 'joint', ownershipPercent: 50, coOwners: 'Spouse',
      reference: 'ending 9876', address: '', beneficiaries: 'Spouse', howToClaim: 'Call the bank.', contactIds: [],
      documentIds: [], securedAgainstId: null, notes: 'Fictional', status: 'closed', lastReviewedOn: '2026-11-16',
    });
  });

  test('blank optional columns get the same defaults as the form', () => {
    const row = onlyRow({ name: 'Minimal', category: 'Savings', country: 'CO', value: '4,500,000' });
    assert.deepEqual(row.errors, []);
    assert.deepEqual(
      { currency: row.item!.currency, valueMinor: row.item!.valueMinor, ownership: row.item!.ownership, share: row.item!.ownershipPercent, status: row.item!.status, valuedOn: row.item!.valuedOn, reviewed: row.item!.lastReviewedOn },
      { currency: 'COP', valueMinor: 450_000_000, ownership: 'sole', share: 100, status: 'active', valuedOn: TODAY, reviewed: TODAY },
    );
  });

  /** Ways people (or spreadsheet apps) write the same thing. Each must read as the expected value. */
  const accepted: { column: ImportColumnKey; input: string; field: string; expected: unknown }[] = [
    { column: 'category', input: 'bank_account', field: 'category', expected: 'bank_account' },
    { column: 'category', input: 'BANK ACCOUNT', field: 'category', expected: 'bank_account' },
    { column: 'category', input: 'Life insurance', field: 'category', expected: 'insurance' },
    { column: 'category', input: 'credit-card', field: 'category', expected: 'credit_card' },
    { column: 'country', input: 'United Kingdom', field: 'country', expected: 'UK' },
    { column: 'country', input: 'gb', field: 'country', expected: 'UK' },
    { column: 'country', input: 'USA', field: 'country', expected: 'US' },
    { column: 'country', input: 'colombia', field: 'country', expected: 'CO' },
    { column: 'currency', input: 'gbp', field: 'currency', expected: 'GBP' },
    { column: 'value', input: '0', field: 'valueMinor', expected: 0 },
    { column: 'value', input: '1234.5', field: 'valueMinor', expected: 123_450 },
    { column: 'value', input: '$1,234.56', field: 'valueMinor', expected: 123_456 },
    { column: 'value', input: 'COP 650,000,000', field: 'valueMinor', expected: 65_000_000_000 },
    { column: 'status', input: 'ACTIVE', field: 'status', expected: 'active' },
    { column: 'valuedOn', input: '2024-02-29', field: 'valuedOn', expected: '2024-02-29' },
    { column: 'valuedOn', input: TODAY, field: 'valuedOn', expected: TODAY },
  ];
  for (const { column, input, field, expected } of accepted) {
    test(`reads ${column} "${input}" as ${JSON.stringify(expected)}`, () => {
      const row = onlyRow(buildImportRow({ [column]: input }));
      assert.deepEqual(row.errors, []);
      assert.deepEqual((row.item as unknown as Record<string, unknown>)[field], expected);
    });
  }

  /** Each case breaks exactly one rule, so a failure points straight at it. */
  const rejected: { name: string; change: ImportRowValues; column: string; message: RegExp }[] = [
    { name: 'blank name', change: { name: '  ' }, column: 'Name', message: /^Name is required$/ },
    { name: 'name too long', change: { name: 'x'.repeat(121) }, column: 'Name', message: /120 characters/ },
    { name: 'blank type', change: { category: '' }, column: 'Type', message: /^Type is required$/ },
    { name: 'unknown type', change: { category: 'Yacht' }, column: 'Type', message: /"Yacht" isn't a type Kinfolio knows/ },
    { name: 'unsupported country', change: { country: 'France' }, column: 'Country', message: /Use US, UK or CO/ },
    { name: 'unsupported currency', change: { currency: 'EUR' }, column: 'Currency', message: /Use USD, GBP or COP/ },
    { name: 'blank value', change: { value: '' }, column: 'Value', message: /^Value is required$/ },
    { name: 'value with a minus sign', change: { value: '-250' }, column: 'Value', message: /positive amount owed/ },
    { name: 'value in accounting brackets', change: { value: '(250.00)' }, column: 'Value', message: /positive amount owed/ },
    { name: 'value with dots for thousands', change: { value: '4.500.000' }, column: 'Value', message: /like 1,234.56/ },
    { name: 'value with three decimals', change: { value: '12.345' }, column: 'Value', message: /like 1,234.56/ },
    { name: 'value as words', change: { value: 'about a thousand' }, column: 'Value', message: /like 1,234.56/ },
    { name: 'US-style date from Excel', change: { valuedOn: '11/15/2026' }, column: 'Value checked on', message: /YYYY-MM-DD.*local format/ },
    { name: 'written-out date', change: { lastReviewedOn: '15 Nov 2026' }, column: 'Last reviewed on', message: /YYYY-MM-DD/ },
    { name: 'impossible date', change: { valuedOn: '2026-02-30' }, column: 'Value checked on', message: /valid date/ },
    { name: 'future date', change: { lastReviewedOn: '2026-12-02' }, column: 'Last reviewed on', message: /future/ },
    { name: 'unknown ownership', change: { ownership: 'Shared' }, column: 'Ownership', message: /Sole, Joint, Trust or Company/ },
    { name: 'joint with no share', change: { ownership: 'joint', coOwners: 'Spouse' }, column: 'Your share %', message: /Enter your share for joint/ },
    { name: 'share as words', change: { ownership: 'joint', coOwners: 'Spouse', ownershipPercent: 'half' }, column: 'Your share %', message: /as a number/ },
    { name: 'share over 100', change: { ownership: 'joint', coOwners: 'Spouse', ownershipPercent: '100.01' }, column: 'Your share %', message: /between/ },
    { name: 'sole owner below 100%', change: { ownershipPercent: '50' }, column: 'Your share %', message: /Sole ownership must be 100%/ },
    { name: 'joint with no co-owner', change: { ownership: 'Joint', ownershipPercent: '50' }, column: 'Co-owners', message: /who else/ },
    { name: 'full card number', change: { reference: '4111 1111 1111 1111' }, column: 'Reference', message: /last 4 digits/ },
    { name: 'full IBAN', change: { reference: 'GB29 NWBK 6016 1331 9268 19' }, column: 'Reference', message: /last 4 digits/ },
    { name: 'unknown status', change: { status: 'Sold' }, column: 'Status', message: /Active or Closed/ },
    { name: 'how to claim too long', change: { howToClaim: 'x'.repeat(4001) }, column: 'How to claim', message: /4000 characters/ },
  ];
  for (const { name, change, column, message } of rejected) {
    test(`rejects ${name}`, () => {
      const row = onlyRow(buildImportRow(change));
      assert.equal(row.item, null);
      assert.deepEqual(row.errors.map((e) => e.column), [column]);
      assert.match(row.errors[0].message, message);
    });
  }

  test('reports every problem in a row at once, in column order', () => {
    const row = onlyRow(buildImportRow({ name: '', country: 'FR', value: '-1', status: 'gone' }));
    assert.deepEqual(row.errors.map((e) => e.column), ['Name', 'Country', 'Value', 'Status']);
  });

  test('a row with more values than headings is flagged', () => {
    const csv = buildImportCsv([buildImportRow()], ['name', 'category', 'country', 'value']).replace(/\r\n$/, ',surprise\r\n');
    const [row] = previewImport(csv, [], TODAY).rows;
    assert.match(row.errors[0].message, /more values than there are headings/);
  });
});

describe('previewImport: names and links', () => {
  test('a name already in the vault is refused, whatever its case', () => {
    const row = onlyRow(buildImportRow({ name: '  manchester FLAT ' }));
    assert.match(row.errors[0].message, /already in Kinfolio/);
  });

  test('a name used twice in the file is refused on the second row', () => {
    const preview = previewRows([buildImportRow({ name: 'Same' }), buildImportRow({ name: 'same' })]);
    assert.deepEqual(preview.rows[0].errors, []);
    assert.deepEqual(preview.rows[1].errors, [{ column: 'Name', message: 'Row 2 has the same name. Each item needs its own name.' }]);
  });

  const mortgage = (securedAgainst: string, category = 'Mortgage') =>
    buildImportRow({ name: 'New mortgage', category, country: 'UK', securedAgainst });

  test('a debt can be secured against an item already in the vault', () => {
    assert.deepEqual(onlyRow(mortgage('Manchester flat')).securedAgainst, { existingId: 'existing-flat' });
  });

  test('a debt can be secured against another row of the file, above or below it', () => {
    const preview = previewRows([mortgage('New house'), buildImportRow({ name: 'New house', category: 'Property' })]);
    assert.equal(preview.errorCount, 0);
    assert.deepEqual(preview.rows[0].securedAgainst, { row: 3 });
  });

  const badLinks: { name: string; row: ImportRowValues; message: RegExp }[] = [
    { name: 'an item that does not exist', row: mortgage('Nowhere'), message: /no item called "Nowhere"/ },
    { name: 'another debt', row: mortgage('Manchester flat mortgage'), message: /is a debt/ },
    { name: 'itself', row: mortgage('New mortgage'), message: /itself/ },
    { name: 'a name two items share', row: mortgage('TWIN'), message: /More than one item/ },
    { name: 'anything, when the row is not a debt', row: mortgage('Manchester flat', 'Savings'), message: /Only a mortgage, loan or credit card/ },
  ];
  for (const { name, row, message } of badLinks) {
    test(`a debt cannot be secured against ${name}`, () => {
      const result = onlyRow(row);
      assert.deepEqual(result.errors.map((e) => e.column), ['Secured against']);
      assert.match(result.errors[0].message, message);
    });
  }
});

describe('previewImport: the file as a whole', () => {
  const fileCases: { name: string; csv: string; message: RegExp }[] = [
    { name: 'an empty file', csv: '', message: /empty/ },
    { name: 'blank lines only', csv: '\r\n,,\r\n', message: /empty/ },
    { name: 'headings only', csv: buildImportCsv([]), message: /no rows to import/ },
    { name: 'missing required columns', csv: 'Name,Value\nx,1\n', message: /missing the columns "Type", "Country"/ },
    { name: 'a column twice', csv: 'Name,Type,Country,Value,Amount\nx,Savings,US,1,2\n', message: /"Value" appears more than once/ },
    { name: 'no heading row', csv: 'Savings account,Savings,US,100\n', message: /check the first row holds the headings/ },
    { name: 'an unclosed quote', csv: 'Name,Type,Country,Value\n"x,Savings,US,1\n', message: /couldn't be read: a quoted value in row 2/ },
  ];
  for (const { name, csv, message } of fileCases) {
    test(`refuses ${name}`, () => {
      const preview = previewImport(csv, [], TODAY);
      assert.equal(preview.fileErrors.length, 1);
      assert.match(preview.fileErrors[0], message);
      assert.deepEqual(preview.rows, []);
    });
  }

  test(`accepts ${IMPORT_MAX_ROWS} rows and refuses ${IMPORT_MAX_ROWS + 1}`, () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => buildImportRow({ name: `Row ${i}` }));
    assert.equal(previewRows(rows(IMPORT_MAX_ROWS), []).validCount, IMPORT_MAX_ROWS);
    assert.match(previewRows(rows(IMPORT_MAX_ROWS + 1), []).fileErrors[0], /at most 500/);
  });

  test('unknown columns are listed and ignored', () => {
    const csv = 'Name,Type,Country,Value,Colour\nRed car,Vehicle,US,100,red\n';
    const preview = previewImport(csv, [], TODAY);
    assert.deepEqual(preview.ignoredColumns, ['Colour']);
    assert.equal(preview.validCount, 1);
  });
});

describe('previewImport: files saved by spreadsheet apps', () => {
  test('Excel in Colombia: semicolons, a byte-order mark, accents and Windows line endings', () => {
    const preview = previewImport(fixture('excel-semicolons.csv'), [], TODAY);
    assert.deepEqual([preview.fileErrors, preview.errorCount], [[], 0]);
    assert.deepEqual(preview.rows.map((r) => [r.row, r.item!.name, r.item!.currency, r.item!.valueMinor]), [
      [2, 'Cuenta corriente Bogotá', 'COP', 450_000_000],
      [3, 'Apartamento Cartagena', 'COP', 35_000_000_000],
      [4, 'Crédito hipotecario Cartagena', 'COP', 12_000_000_000],
    ]);
    assert.equal(preview.rows[1].item!.howToClaim, 'Sucesión ante notario; ver escritura');
    assert.deepEqual(preview.rows[2].securedAgainst, { row: 3 });
  });

  test('Google Sheets: lower-case headings, a multi-line cell, a blank row and an extra column', () => {
    const preview = previewImport(fixture('google-sheets.csv'), [], TODAY);
    assert.deepEqual(preview.ignoredColumns, ['Account owner']);
    assert.equal(preview.errorCount, 0);
    assert.deepEqual(preview.rows.map((r) => r.row), [2, 3, 5]);
    assert.equal(preview.rows[0].item!.howToClaim, '1. Call the broker.\n2. Send the death certificate.');
    assert.equal(preview.rows[1].item!.lastReviewedOn, TODAY);
  });

  test('a file with a problem in nearly every row: each row says what is wrong', () => {
    const preview = previewImport(fixture('problems.csv'), [], TODAY);
    const byName = Object.fromEntries(preview.rows.map((r) => [`${r.row} ${r.values.name}`, r.errors.map((e) => e.column)]));
    assert.deepEqual(byName, {
      '2 Good row': [],
      '3 ': ['Name'],
      '4 Boat': ['Type'],
      '5 Paris flat': ['Country', 'Currency'],
      '6 Overdraft': ['Value'],
      '7 Excel date': ['Value checked on'],
      '8 Future': ['Value checked on'],
      '9 Shared': ['Your share %', 'Co-owners'],
      '10 Card': ['Reference'],
      '11 Car loan': ['Secured against'],
      '12 Good row': ['Name', 'Status'],
    });
    assert.deepEqual([preview.validCount, preview.errorCount], [1, 10]);
  });
});

describe('planImport', () => {
  test('gives every row a new id and links debts to rows by their new ids', () => {
    const preview = previewImport(fixture('excel-semicolons.csv'), [], TODAY);
    let n = 0;
    const planned = planImport(preview, () => `new-${++n}`);
    assert.deepEqual(planned.map((a) => [a.id, a.securedAgainstId]), [['new-1', null], ['new-2', null], ['new-3', 'new-2']]);
  });

  test('keeps links to items already in the vault', () => {
    const preview = previewRows([buildImportRow({ category: 'Loan', securedAgainst: 'Manchester flat' })]);
    assert.equal(planImport(preview, () => 'x')[0].securedAgainstId, 'existing-flat');
  });

  test('refuses a preview with any problem, so an import is all-or-nothing', () => {
    const preview = previewRows([buildImportRow(), buildImportRow({ value: 'oops' })]);
    assert.throws(() => planImport(preview, () => 'x'), /no problems/);
  });
});
