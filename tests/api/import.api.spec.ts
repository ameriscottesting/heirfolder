import { readFileSync } from 'node:fs';
import { test, expect } from './api-fixtures';
import { buildAsset, buildImportCsv, buildImportRow, SEED, uid } from '../data/factories';
import { IMPORT_COLUMNS, parseCsv, type ImportPreview } from '../../src/shared/asset-import';
import type { VaultData } from '../../src/shared/types';
import { TEST_TODAY } from '../support/constants';

const fixture = (name: string) => readFileSync(new URL(`../data/import/${name}`, import.meta.url), 'utf8');

/** Fixture files use fixed names. Give each run its own, so a leftover from a failed run can't clash. */
const withUniqueNames = (csv: string, names: string[], suffix = uid()) =>
  names.reduce((text, name) => text.split(name).join(`${name} ${suffix}`), csv);

test.describe('Spreadsheet import API', () => {
  test('the template downloads as a UTF-8 CSV with every column @smoke', async ({ owner }) => {
    const res = await owner.get('/api/import/assets/template');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers()['content-disposition']).toBe('attachment; filename="kinfolio-assets-template.csv"');
    expect(res.headers()['cache-control']).toBe('no-store');
    const body = (await res.body()).toString('utf8');
    expect(body.startsWith('﻿'), 'starts with a byte-order mark so Excel reads UTF-8').toBe(true);
    expect(parseCsv(body)[0].cells).toEqual(IMPORT_COLUMNS.map((c) => c.header));
  });

  test('preview checks every row and changes nothing', async ({ owner }) => {
    const good = buildImportRow();
    const csv = buildImportCsv([good, buildImportRow({ value: '-5' }), buildImportRow({ country: 'FR' })]);
    const res = await owner.post('/api/import/assets/preview', { data: { csv } });
    expect(res.status()).toBe(200);
    const preview = (await res.json()) as ImportPreview;
    expect(preview).toMatchObject({ fileErrors: [], validCount: 1, errorCount: 2 });
    expect(preview.rows.map((r) => [r.row, r.errors.map((e) => e.column)])).toEqual([[2, []], [3, ['Value']], [4, ['Country']]]);
    // Other tests add items in parallel, so look for this test's own row rather than comparing the whole vault.
    const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
    expect(vault.assets.some((a) => a.name === good.name)).toBe(false);
  });

  test('import creates every row, with the mortgage linked to the flat @smoke', async ({ seed }) => {
    const suffix = uid();
    const csv = withUniqueNames(fixture('excel-semicolons.csv'), ['Cuenta corriente Bogotá', 'Apartamento Cartagena', 'Crédito hipotecario Cartagena'], suffix);

    const [account, flat, mortgage] = await seed.importCsv(csv);

    expect(account).toEqual({
      id: expect.any(String), name: `Cuenta corriente Bogotá ${suffix}`, category: 'bank_account', country: 'CO',
      institution: 'Banco Ficticio', currency: 'COP', valueMinor: 450_000_000, valuedOn: '2026-11-20', ownership: 'sole',
      ownershipPercent: 100, coOwners: '', reference: 'ending 0042', address: '', beneficiaries: '',
      howToClaim: 'Llamar al banco', contactIds: [], documentIds: [], securedAgainstId: null, notes: '', status: 'active',
      lastReviewedOn: '2026-11-20',
    });
    expect(flat).toMatchObject({ ownership: 'joint', ownershipPercent: 50, valueMinor: 35_000_000_000 });
    expect(mortgage).toMatchObject({ category: 'mortgage', securedAgainstId: flat.id });
  });

  test('a debt in the file can be secured against an item already in the vault', async ({ seed }) => {
    const [loan] = await seed.importCsv(buildImportCsv([
      buildImportRow({ name: `Flat loan ${uid()}`, category: 'Loan', country: 'UK', securedAgainst: 'Manchester flat' }),
    ]));
    expect(loan.securedAgainstId).toBe(SEED.ukFlat);
    expect(loan.currency).toBe('GBP');
  });

  test('one bad row means nothing is imported', async ({ owner }) => {
    const good = buildImportRow();
    const csv = buildImportCsv([good, buildImportRow({ reference: '4111 1111 1111 1111' })]);
    const res = await owner.post('/api/import/assets', { data: { csv } });
    expect(res.status()).toBe(422);
    const body = await res.json();
    expect(body.error).toBe('Nothing was imported. Fix the rows with problems and try again.');
    expect(body.preview.rows[1].errors).toEqual([{ column: 'Reference', message: 'Store only the last 4 digits, not the full number' }]);
    const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
    expect(vault.assets.some((a) => a.name === good.name)).toBe(false);
  });

  test('importing the same file twice is refused the second time', async ({ owner, seed }) => {
    const csv = buildImportCsv([buildImportRow(), buildImportRow()]);
    await seed.importCsv(csv);
    const again = await owner.post('/api/import/assets', { data: { csv } });
    expect(again.status()).toBe(422);
    const { preview } = await again.json();
    expect(preview.errorCount).toBe(2);
    expect(preview.rows[0].errors[0].message).toMatch(/already in Kinfolio/);
  });

  test('a name taken after the preview is caught when importing', async ({ owner, seed }) => {
    const row = buildImportRow();
    const csv = buildImportCsv([row]);
    expect((await (await owner.post('/api/import/assets/preview', { data: { csv } })).json()).validCount).toBe(1);
    await seed.createAsset(buildAsset({ name: row.name }));
    expect((await owner.post('/api/import/assets', { data: { csv } })).status()).toBe(422);
  });

  test('the server uses its own clock for "today"', async ({ owner }) => {
    const csv = buildImportCsv([buildImportRow({ valuedOn: '', lastReviewedOn: '' })]);
    const preview = (await (await owner.post('/api/import/assets/preview', { data: { csv } })).json()) as ImportPreview;
    expect(preview.rows[0].item).toMatchObject({ valuedOn: TEST_TODAY, lastReviewedOn: TEST_TODAY });
  });

  /** File-level problems, from the request body down to the CSV. */
  const badRequests: { name: string; data: unknown; status: number; error: RegExp }[] = [
    { name: 'no csv field', data: {}, status: 400, error: /as "csv"/ },
    { name: 'csv that is not text', data: { csv: ['Name'] }, status: 400, error: /as "csv"/ },
    { name: 'a file over 1 MB', data: { csv: 'x'.repeat(1_100_000) }, status: 413, error: /too large/ },
  ];
  for (const { name, data, status, error } of badRequests) {
    test(`refuses ${name}`, async ({ owner }) => {
      const res = await owner.post('/api/import/assets/preview', { data });
      expect(res.status()).toBe(status);
      expect((await res.json()).error).toMatch(error);
    });
  }

  test('a file with no rows is refused as a whole, with the reason', async ({ owner }) => {
    const res = await owner.post('/api/import/assets', { data: { csv: buildImportCsv([]) } });
    expect(res.status()).toBe(422);
    expect((await res.json()).preview.fileErrors).toEqual(['There are no rows to import. Add one row per item under the headings.']);
  });

  test('text that looks like markup or a formula is stored as plain text', async ({ seed }) => {
    const name = `<img src=x onerror=alert(1)> ${uid()}`;
    const [asset] = await seed.importCsv(buildImportCsv([buildImportRow({ name, notes: '=HYPERLINK("http://example.com")' })]));
    expect(asset.name).toBe(name);
    expect(asset.notes).toBe('=HYPERLINK("http://example.com")');
  });
});
