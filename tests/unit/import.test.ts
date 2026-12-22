import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { CsvError, detectDelimiter, parseCsv } from '../../src/shared/csv';
import {
  buildTemplateCsv,
  IMPORT_COLUMNS,
  IMPORT_KINDS,
  IMPORT_MAX_ROWS,
  planImport,
  previewImport,
  type ImportVault,
} from '../../src/shared/import';
import { buildContactRow, buildDocumentRow, buildImportCsv, buildImportRow, buildStepRow, type ImportRowValues } from '../data/factories';

const TODAY = '2026-12-01';
const fixture = (name: string) => readFileSync(new URL(`../data/import/${name}`, import.meta.url), 'utf8');

/** What's already in the vault, for duplicate, "secured against", contact and document checks. */
const VAULT: ImportVault = {
  assets: [
    { id: 'existing-flat', name: 'Manchester flat', category: 'property' },
    { id: 'existing-mortgage', name: 'Manchester flat mortgage', category: 'mortgage' },
    { id: 'twin-1', name: 'Twin', category: 'property' },
    { id: 'twin-2', name: 'twin', category: 'vehicle' },
  ],
  contacts: [
    { id: 'contact-priya', name: 'Priya Shah' },
    { id: 'contact-andres', name: 'Andrés Restrepo' },
    { id: 'contact-sam-1', name: 'Sam Lee' },
    { id: 'contact-sam-2', name: 'SAM LEE' },
  ],
  documents: [
    { id: 'doc-will', title: 'Will (England)' },
    { id: 'doc-deed', title: 'Medellín deed' },
  ],
};
const EMPTY: ImportVault = { assets: [], contacts: [], documents: [] };

const previewRows = (rows: ImportRowValues[], vault = VAULT) => previewImport('assets', buildImportCsv(rows), vault, TODAY);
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

describe('asset template', () => {
  const template = buildTemplateCsv('assets');

  test('has every column, in order, under its template heading', () => {
    assert.deepEqual(parseCsv(template)[0].cells, IMPORT_COLUMNS.assets.map((c) => c.header));
  });

  test('imports nothing as downloaded: every example row is skipped', () => {
    const preview = previewImport('assets', template, EMPTY, TODAY);
    assert.deepEqual(preview.fileErrors, ['There are no rows to import. Add one row per item under the headings.']);
  });

  test('its examples are valid once the "#" is removed, including the mortgage linked to the home', () => {
    const uncommented = template.replace(/# Example: /g, '').split('\r\n').filter((l) => !l.startsWith('"# Rows')).join('\r\n');
    const preview = previewImport('assets', uncommented, EMPTY, TODAY);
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
  const accepted: { column: string; input: string; field: string; expected: unknown }[] = [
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
    { name: 'unknown type', change: { category: 'Yacht' }, column: 'Type', message: /"Yacht" isn't a type HeirFolder knows/ },
    { name: 'unknown country', change: { country: 'Narnia' }, column: 'Country', message: /"Narnia" isn't a country HeirFolder recognises/ },
    { name: 'unknown currency', change: { currency: 'XYZ' }, column: 'Currency', message: /"XYZ" isn't a currency code/ },
    { name: 'currency written as a name', change: { currency: 'Euro' }, column: 'Currency', message: /3-letter code/ },
    { name: 'decimals in a currency without them', change: { country: 'JP', value: '1,500.50' }, column: 'Value', message: /whole amount.*Japanese Yen has no decimals/ },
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

  const anywhere: [ImportRowValues, string, string, number][] = [
    [{ country: 'France' }, 'FR', 'EUR', 1_234_56],
    [{ country: 'fr', currency: 'eur' }, 'FR', 'EUR', 1_234_56],
    [{ country: 'Japan', value: '120,000' }, 'JP', 'JPY', 120_000],
    [{ country: 'Kuwait', value: '1,234.567' }, 'KW', 'KWD', 1_234_567],
    [{ country: 'GB' }, 'UK', 'GBP', 1_234_56],
    [{ country: 'England' }, 'UK', 'GBP', 1_234_56],
    [{ country: 'Trinidad and Tobago' }, 'TT', 'TTD', 1_234_56],
    [{ country: 'Côte d’Ivoire' }, 'CI', 'XOF', 1_235],
    [{ country: 'Spain', currency: 'USD' }, 'ES', 'USD', 1_234_56],
  ];
  for (const [change, country, currency, valueMinor] of anywhere) {
    test(`reads ${JSON.stringify(change)} as ${country} in ${currency}`, () => {
      const row = onlyRow(buildImportRow({ value: '1,234.56', ...change }));
      if (currency === 'XOF') {
        // West African CFA francs have no decimals, so 1,234.56 is refused; a whole amount is fine.
        assert.match(row.errors[0]?.message ?? '', /whole amount/);
        return;
      }
      assert.deepEqual(row.errors, []);
      const item = row.item as unknown as Record<string, unknown>;
      assert.deepEqual([item.country, item.currency, item.valueMinor], [country, currency, valueMinor]);
    });
  }

  test('reports every problem in a row at once, in column order', () => {
    const row = onlyRow(buildImportRow({ name: '', country: 'Narnia', value: '-1', status: 'gone' }));
    assert.deepEqual(row.errors.map((e) => e.column), ['Name', 'Country', 'Value', 'Status']);
  });

  test('a row with more values than headings is flagged', () => {
    const csv = buildImportCsv([buildImportRow()], { columns: ['name', 'category', 'country', 'value'] }).replace(/\r\n$/, ',surprise\r\n');
    const [row] = previewImport('assets', csv, EMPTY, TODAY).rows;
    assert.match(row.errors[0].message, /more values than there are headings/);
  });
});

describe('previewImport: names and links', () => {
  test('a name already in the vault is refused, whatever its case', () => {
    const row = onlyRow(buildImportRow({ name: '  manchester FLAT ' }));
    assert.match(row.errors[0].message, /already in HeirFolder/);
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
      const preview = previewImport('assets', csv, EMPTY, TODAY);
      assert.equal(preview.fileErrors.length, 1);
      assert.match(preview.fileErrors[0], message);
      assert.deepEqual(preview.rows, []);
    });
  }

  test(`accepts ${IMPORT_MAX_ROWS} rows and refuses ${IMPORT_MAX_ROWS + 1}`, () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => buildImportRow({ name: `Row ${i}` }));
    assert.equal(previewRows(rows(IMPORT_MAX_ROWS), EMPTY).validCount, IMPORT_MAX_ROWS);
    assert.match(previewRows(rows(IMPORT_MAX_ROWS + 1), EMPTY).fileErrors[0], /at most 500/);
  });

  test('unknown columns are listed and ignored', () => {
    const csv = 'Name,Type,Country,Value,Colour\nRed car,Vehicle,US,100,red\n';
    const preview = previewImport('assets', csv, EMPTY, TODAY);
    assert.deepEqual(preview.ignoredColumns, ['Colour']);
    assert.equal(preview.validCount, 1);
  });
});

describe('previewImport: files saved by spreadsheet apps', () => {
  test('Excel in Colombia: semicolons, a byte-order mark, accents and Windows line endings', () => {
    const preview = previewImport('assets', fixture('excel-semicolons.csv'), EMPTY, TODAY);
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
    const preview = previewImport('assets', fixture('google-sheets.csv'), EMPTY, TODAY);
    assert.deepEqual(preview.ignoredColumns, ['Account owner']);
    assert.equal(preview.errorCount, 0);
    assert.deepEqual(preview.rows.map((r) => r.row), [2, 3, 5]);
    assert.equal(preview.rows[0].item!.howToClaim, '1. Call the broker.\n2. Send the death certificate.');
    assert.equal(preview.rows[1].item!.lastReviewedOn, TODAY);
  });

  test('a file with a problem in nearly every row: each row says what is wrong', () => {
    const preview = previewImport('assets', fixture('problems.csv'), EMPTY, TODAY);
    const byName = Object.fromEntries(preview.rows.map((r) => [`${r.row} ${r.values.name}`, r.errors.map((e) => e.column)]));
    assert.deepEqual(byName, {
      '2 Good row': [],
      '3 ': ['Name'],
      '4 Boat': ['Type'],
      '5 Atlantis villa': ['Country', 'Currency'],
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
    const preview = previewImport('assets', fixture('excel-semicolons.csv'), EMPTY, TODAY);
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

describe('assets: linking contacts and documents by name', () => {
  test('names in the Contacts and Documents columns become links, whatever their case', () => {
    const row = onlyRow(buildImportRow({ contacts: 'priya shah; Andrés Restrepo', documents: 'WILL (ENGLAND)' }));
    assert.deepEqual(row.errors, []);
    assert.deepEqual([row.item!.contactIds, row.item!.documentIds], [['contact-priya', 'contact-andres'], ['doc-will']]);
  });

  test('a line break separates names too, and a name given twice links once', () => {
    const row = onlyRow(buildImportRow({ contacts: 'Priya Shah\nPriya Shah;' }));
    assert.deepEqual(row.item!.contactIds, ['contact-priya']);
  });

  const badLinks: { name: string; change: ImportRowValues; column: string; message: RegExp }[] = [
    { name: 'a contact that is not in HeirFolder', change: { contacts: 'Priya Shah; Nobody' }, column: 'Contacts', message: /^No contact called "Nobody" in HeirFolder\. Import or add contacts first/ },
    { name: 'two missing contacts', change: { contacts: 'Nobody; No one' }, column: 'Contacts', message: /No contacts called "Nobody", "No one"/ },
    { name: 'a contact name two contacts share', change: { contacts: 'Sam Lee' }, column: 'Contacts', message: /More than one contact is called "Sam Lee"/ },
    { name: 'a document that is not in HeirFolder', change: { documents: 'Lost deed' }, column: 'Documents', message: /No document called "Lost deed".*Import or add documents first/ },
  ];
  for (const { name, change, column, message } of badLinks) {
    test(`refuses ${name}`, () => {
      const row = onlyRow(buildImportRow(change));
      assert.deepEqual(row.errors.map((e) => e.column), [column]);
      assert.match(row.errors[0].message, message);
    });
  }
});

describe('contacts', () => {
  const contactRow = (values: ImportRowValues, vault = VAULT) => {
    const preview = previewImport('contacts', buildImportCsv([values], { kind: 'contacts' }), vault, TODAY);
    assert.deepEqual(preview.fileErrors, []);
    return preview.rows[0];
  };

  test('a complete row becomes the same contact the form would make', () => {
    const row = contactRow({
      name: 'Lucía Gómez', role: 'Accountant', organisation: 'Gómez Contadores', country: 'Colombia',
      phone: '+57 604 000 0000', email: 'lucia@example.co', languages: 'Spanish', notes: 'Fictional',
    });
    assert.deepEqual(row.item, {
      name: 'Lucía Gómez', role: 'accountant', organisation: 'Gómez Contadores', country: 'CO',
      phone: '+57 604 000 0000', email: 'lucia@example.co', languages: 'Spanish', notes: 'Fictional',
    });
  });

  const roles: [string, string][] = [
    ['lawyer', 'lawyer'], ['Financial adviser', 'financial_adviser'], ['financial advisor', 'financial_adviser'],
    ['Solicitor', 'lawyer'], ['Notary', 'lawyer'], ['notario', 'lawyer'], ['pension_provider', 'pension_provider'],
    ['Property manager', 'property_manager'], ['CPA', 'accountant'],
  ];
  for (const [input, expected] of roles) {
    test(`reads the role "${input}" as ${expected}`, () => {
      assert.equal(contactRow(buildContactRow({ role: input })).item?.role, expected);
    });
  }

  const rejected: { name: string; change: ImportRowValues; column: string; message: RegExp }[] = [
    { name: 'blank name', change: { name: '' }, column: 'Name', message: /required/ },
    { name: 'name too long', change: { name: 'x'.repeat(121) }, column: 'Name', message: /120 characters/ },
    { name: 'blank role', change: { role: '' }, column: 'Role', message: /^Role is required$/ },
    { name: 'unknown role', change: { role: 'Butler' }, column: 'Role', message: /"Butler" isn't a role HeirFolder knows/ },
    { name: 'unknown country', change: { country: 'Atlantis' }, column: 'Country', message: /isn't a country HeirFolder recognises/ },
    { name: 'neither phone nor email', change: { phone: '', email: '' }, column: 'Phone', message: /phone number or email/ },
    { name: 'invalid email', change: { email: 'lucia@' }, column: 'Email', message: /valid email/ },
    { name: 'a name already in HeirFolder', change: { name: 'PRIYA SHAH' }, column: 'Name', message: /"PRIYA SHAH" is already in HeirFolder.*same contact/ },
  ];
  for (const { name, change, column, message } of rejected) {
    test(`rejects ${name}`, () => {
      const row = contactRow(buildContactRow(change));
      assert.deepEqual(row.errors.map((e) => e.column), [column]);
      assert.match(row.errors[0].message, message);
    });
  }

  test('"Organization" and "Telephone" are understood as headings', () => {
    const preview = previewImport('contacts', 'Name,Role,Country,Organization,Telephone\nAna,Bank,CO,Banco Ficticio,+57 1\n', EMPTY, TODAY);
    assert.deepEqual(preview.ignoredColumns, []);
    assert.deepEqual([preview.rows[0].item?.organisation, preview.rows[0].item?.phone], ['Banco Ficticio', '+57 1']);
  });
});

describe('documents', () => {
  const documentRow = (values: ImportRowValues) =>
    previewImport('documents', buildImportCsv([values], { kind: 'documents' }), VAULT, TODAY).rows[0];

  test('a complete row becomes the same document the form would make', () => {
    const row = documentRow({ title: 'Marriage certificate', type: 'marriage certificate', country: 'UK', location: 'Fireproof box', needsApostille: 'Yes', notes: 'Fictional' });
    assert.deepEqual(row.item, { title: 'Marriage certificate', type: 'marriage_certificate', country: 'UK', location: 'Fireproof box', needsApostille: true, notes: 'Fictional' });
  });

  const apostille: [string, boolean][] = [['Yes', true], ['y', true], ['TRUE', true], ['Sí', true], ['No', false], ['n', false], ['', false]];
  for (const [input, expected] of apostille) {
    test(`reads "Needs apostille" of "${input}" as ${expected}`, () => {
      assert.equal(documentRow(buildDocumentRow({ needsApostille: input })).item?.needsApostille, expected);
    });
  }

  const types: [string, string][] = [['Passport', 'identity'], ['Title deed', 'deed'], ['Escritura', 'deed'], ['Lasting power of attorney', 'power_of_attorney'], ['tax_return', 'tax_return']];
  for (const [input, expected] of types) {
    test(`reads the type "${input}" as ${expected}`, () => {
      assert.equal(documentRow(buildDocumentRow({ type: input })).item?.type, expected);
    });
  }

  const rejected: { name: string; change: ImportRowValues; column: string; message: RegExp }[] = [
    { name: 'blank title', change: { title: '' }, column: 'Title', message: /required/ },
    { name: 'unknown type', change: { type: 'Treasure map' }, column: 'Type', message: /isn't a type HeirFolder knows/ },
    { name: 'blank location', change: { location: '' }, column: 'Where the original is', message: /where the original is kept/ },
    { name: 'apostille as "maybe"', change: { needsApostille: 'maybe' }, column: 'Needs apostille', message: /Yes or No/ },
    { name: 'a title already in HeirFolder', change: { title: 'medellín deed' }, column: 'Title', message: /already in HeirFolder.*same document/ },
  ];
  for (const { name, change, column, message } of rejected) {
    test(`rejects ${name}`, () => {
      const row = documentRow(buildDocumentRow(change));
      assert.deepEqual(row.errors.map((e) => e.column), [column]);
      assert.match(row.errors[0].message, message);
    });
  }

  test('"Name" works as the heading for the title', () => {
    const preview = previewImport('documents', 'Name,Type,Country,Location\nWill,Will,US,Safe\n', EMPTY, TODAY);
    assert.equal(preview.rows[0].item?.title, 'Will');
  });
});

describe('every template', () => {
  for (const kind of IMPORT_KINDS) {
    test(`${kind}: imports nothing as downloaded, and its examples are valid once the "#" is removed`, () => {
      const template = buildTemplateCsv(kind);
      assert.deepEqual(parseCsv(template)[0].cells, IMPORT_COLUMNS[kind].map((c) => c.header));
      assert.match(previewImport(kind, template, EMPTY, TODAY).fileErrors[0], /no rows to import/);
      const uncommented = template.replace(/# Example: /g, '').split('\r\n').filter((l) => !l.startsWith('"# Rows')).join('\r\n');
      const preview = previewImport(kind, uncommented, EMPTY, TODAY);
      assert.equal(preview.errorCount, 0, JSON.stringify(preview.rows.map((r) => r.errors)));
      assert.ok(preview.validCount >= 2);
    });
  }

  test('planImport gives contacts and documents new ids and nothing else changes', () => {
    const preview = previewImport('contacts', buildImportCsv([buildContactRow()], { kind: 'contacts' }), EMPTY, TODAY);
    const [planned] = planImport(preview, () => 'new-id');
    assert.deepEqual(planned, { id: 'new-id', ...preview.rows[0].item! });
    assert.equal('securedAgainstId' in planned, false);
  });
});


describe('importing only the rows that are ready', () => {
  const mixed = () => previewRows([
    buildImportRow({ name: 'Good one' }),
    buildImportRow({ name: 'Bad one', value: '-5' }),
    buildImportRow({ name: 'Good two' }),
  ]);

  test('all or nothing is still the default', () => {
    assert.throws(() => planImport(mixed(), () => 'id'), /no problems/);
  });

  test('skipInvalid plans the ready rows, in file order, and leaves the rest out', () => {
    let n = 0;
    const planned = planImport(mixed(), () => `id-${++n}`, { skipInvalid: true });
    assert.deepEqual(planned.map((p) => [p.id, p.name]), [['id-1', 'Good one'], ['id-2', 'Good two']]);
  });

  test('skipInvalid still needs at least one ready row, and a readable file', () => {
    const allBad = previewRows([buildImportRow({ value: '-1' }), buildImportRow({ country: 'Narnia' })]);
    assert.throws(() => planImport(allBad, () => 'id', { skipInvalid: true }), /ready rows/);
    const notKinfolio = previewImport('assets', 'Date,Amount\n2026-01-01,3\n', EMPTY, TODAY);
    assert.throws(() => planImport(notKinfolio, () => 'id', { skipInvalid: true }), /ready rows/);
  });

  test('a debt secured on a row with problems is held back too, with the reason', () => {
    const preview = previewRows([
      buildImportRow({ name: 'Broken house', category: 'Property', country: 'UK', value: 'lots' }),
      buildImportRow({ name: 'House mortgage', category: 'Mortgage', country: 'UK', securedAgainst: 'Broken house' }),
      buildImportRow({ name: 'Fine account' }),
    ]);
    assert.equal(preview.errorCount, 2);
    assert.deepEqual(preview.rows[1].errors, [{
      column: 'Secured against',
      message: 'Row 2, which this is secured against, needs fixing first. Both rows are imported together.',
    }]);
    assert.deepEqual(planImport(preview, () => 'id', { skipInvalid: true }).map((p) => p.name), ['Fine account']);
  });

  test('a debt secured on a ready row is linked to that row\'s new id', () => {
    const preview = previewRows([
      buildImportRow({ name: 'Bad', value: '-1' }),
      buildImportRow({ name: 'New house', category: 'Property', country: 'UK' }),
      buildImportRow({ name: 'New house mortgage', category: 'Mortgage', country: 'UK', securedAgainst: 'New house' }),
    ]);
    let n = 0;
    const [house, mortgage] = planImport(preview, () => `id-${++n}`, { skipInvalid: true }) as { id: string; securedAgainstId?: string | null }[];
    assert.equal(mortgage.securedAgainstId, house.id);
  });
});

describe('importing family guide steps', () => {
  const STEPS_VAULT: ImportVault = {
    ...VAULT,
    guideSteps: [{ id: 's1', title: 'Get the death certificate', order: 1 }, { id: 's2', title: 'Call the bank', order: 4 }],
  };
  const previewSteps = (rows: ImportRowValues[], vault = STEPS_VAULT) =>
    previewImport('steps', buildImportCsv(rows, { kind: 'steps' }), vault, TODAY);

  test('reads a step, linking its contact by name', () => {
    const [row] = previewSteps([buildStepRow({ title: 'Call the UK solicitor', order: '2', detail: 'Ask for Priya.', contact: 'priya shah' })]).rows;
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.item, { title: 'Call the UK solicitor', detail: 'Ask for Priya.', order: 2, contactId: 'contact-priya' });
  });

  test('blank orders go after the steps already in HeirFolder, and after any number earlier in the file', () => {
    const preview = previewSteps([buildStepRow(), buildStepRow({ order: '9' }), buildStepRow(), buildStepRow({ order: '2' }), buildStepRow()]);
    assert.deepEqual(preview.rows.map((r) => (r.item as { order: number }).order), [5, 9, 10, 2, 11]);
  });

  test('with no steps yet, blank orders start at 1', () => {
    const preview = previewSteps([buildStepRow(), buildStepRow()], { ...EMPTY, guideSteps: [] });
    assert.deepEqual(preview.rows.map((r) => (r.item as { order: number }).order), [1, 2]);
  });

  const bad: { name: string; row: ImportRowValues; column: string; message: RegExp }[] = [
    { name: 'no step', row: buildStepRow({ title: '' }), column: 'Step', message: /required/ },
    { name: 'a step already in HeirFolder', row: buildStepRow({ title: 'call the BANK' }), column: 'Step', message: /already in HeirFolder/ },
    { name: 'an order that is not a whole number', row: buildStepRow({ order: '2.5' }), column: 'Order', message: /whole number/ },
    { name: 'order 0', row: buildStepRow({ order: '0' }), column: 'Order', message: /1 or more/ },
    { name: 'a contact HeirFolder does not know', row: buildStepRow({ contact: 'Nobody' }), column: 'Contact', message: /No contact called "Nobody"/ },
    { name: 'two contacts', row: buildStepRow({ contact: 'Priya Shah; Andrés Restrepo' }), column: 'Contact', message: /one contact/ },
    { name: 'a contact name two contacts share', row: buildStepRow({ contact: 'Sam Lee' }), column: 'Contact', message: /More than one contact/ },
  ];
  for (const { name, row, column, message } of bad) {
    test(`refuses ${name}`, () => {
      const [result] = previewSteps([row]).rows;
      assert.deepEqual(result.errors.map((e) => e.column), [column]);
      assert.match(result.errors[0].message, message);
    });
  }

  test('a step can be written without details', () => {
    assert.deepEqual(previewSteps([buildStepRow({ detail: '' })]).rows[0].errors, []);
  });
});

describe('previewImport: amounts in the vault\'s number style', () => {
  const inStyle = (numberStyle: 'comma' | 'space', value: string, currency = 'EUR') =>
    previewRows([buildImportRow({ country: 'ES', currency, value })], { ...VAULT, settings: { numberStyle } }).rows[0];

  test('1.234,56 is read as 1234.56 when the vault writes amounts that way', () => {
    const row = inStyle('comma', '1.234,56');
    assert.deepEqual(row.errors, []);
    assert.equal((row.item as { valueMinor: number }).valueMinor, 1_234_56);
  });
  test('1 234,56 in the space style', () => {
    assert.equal((inStyle('space', '1 234,56').item as { valueMinor: number }).valueMinor, 1_234_56);
  });
  test('the error shows an example in the same style', () => {
    assert.equal(inStyle('comma', '1,234.56').errors[0].message, 'Enter an amount like 1.234,56');
    assert.match(inStyle('comma', '1.500,50', 'JPY').errors[0].message, /whole amount like 120\.000/);
  });
});
