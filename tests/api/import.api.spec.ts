import { readFileSync } from 'node:fs';
import { test, expect } from './api-fixtures';
import { buildAsset, buildContactRow, buildDocumentRow, buildImportCsv, buildImportRow, buildStepRow, SEED, uid } from '../data/factories';
import { IMPORT_COLUMNS, IMPORT_KINDS, parseCsv, type ImportPreview } from '../../src/shared/import';
import type { VaultData } from '../../src/shared/types';
import { TEST_TODAY } from '../support/constants';

const fixture = (name: string) => readFileSync(new URL(`../data/import/${name}`, import.meta.url), 'utf8');

/** Fixture files use fixed names. Give each run its own, so a leftover from a failed run can't clash. */
const withUniqueNames = (csv: string, names: string[], suffix = uid()) =>
  names.reduce((text, name) => text.split(name).join(`${name} ${suffix}`), csv);

test.describe('Spreadsheet import API', () => {
  for (const kind of IMPORT_KINDS) {
    test(`the ${kind} template downloads as a UTF-8 CSV with every column @smoke`, async ({ owner }) => {
      const res = await owner.get(`/api/import/${kind}/template`);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers()['content-disposition']).toBe(`attachment; filename="heirfolder-${kind}-template.csv"`);
      expect(res.headers()['cache-control']).toBe('no-store');
      const body = (await res.body()).toString('utf8');
      expect(body.startsWith('\uFEFF'), 'starts with a byte-order mark so Excel reads UTF-8').toBe(true);
      expect(parseCsv(body)[0].cells).toEqual(IMPORT_COLUMNS[kind].map((c) => c.header));
    });
  }

  test('an unknown kind of import is not found, and the wrong method is refused', async ({ owner }) => {
    expect((await owner.get('/api/import/boats/template')).status()).toBe(404);
    expect((await owner.post('/api/import/boats', { data: { csv: 'x' } })).status()).toBe(404);
    expect((await owner.get('/api/import/contacts')).status()).toBe(405);
    expect((await owner.post('/api/import/contacts/template', { data: {} })).status()).toBe(405);
  });

  test('preview checks every row and changes nothing', async ({ owner }) => {
    const good = buildImportRow();
    const csv = buildImportCsv([good, buildImportRow({ value: '-5' }), buildImportRow({ country: 'Narnia' })]);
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
    expect(preview.rows[0].errors[0].message).toMatch(/already in HeirFolder/);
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

  test('contacts and documents import, then assets in another file link to them by name @smoke', async ({ owner, seed }) => {
    const contact = buildContactRow({ role: 'Notary', country: 'CO', phone: '+57 604 000 0000', email: '' });
    const document = buildDocumentRow({ type: 'Escritura', country: 'CO', needsApostille: 'Sí' });
    const [contactId] = await seed.importRecords('contacts', buildImportCsv([contact], { kind: 'contacts' }));
    const [documentId] = await seed.importRecords('documents', buildImportCsv([document], { kind: 'documents' }));

    const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
    expect(vault.contacts.find((c) => c.id === contactId)).toMatchObject({ name: contact.name, role: 'lawyer', country: 'CO', email: '' });
    expect(vault.documents.find((d) => d.id === documentId)).toMatchObject({ title: document.title, type: 'deed', needsApostille: true });

    const [asset] = await seed.importCsv(buildImportCsv([
      buildImportRow({ country: 'CO', contacts: `${contact.name}; Priya Shah`, documents: document.title!.toUpperCase() }),
    ]));
    expect(asset.contactIds).toEqual([contactId, SEED.ukLawyer]);
    expect(asset.documentIds).toEqual([documentId]);

    // The links are real: the contact can't be deleted while the asset names it.
    expect((await owner.delete(`/api/contacts/${contactId}`)).status()).toBe(409);
  });

  test('an asset naming a contact that is not in HeirFolder is refused with a hint to import contacts first', async ({ owner }) => {
    const csv = buildImportCsv([buildImportRow({ contacts: `Nobody ${uid()}` })]);
    const preview = (await (await owner.post('/api/import/assets/preview', { data: { csv } })).json()) as ImportPreview;
    expect(preview.rows[0].errors).toEqual([{ column: 'Contacts', message: expect.stringMatching(/Import or add contacts first/) }]);
  });

  test('importing the same contacts twice is refused the second time', async ({ owner, seed }) => {
    const csv = buildImportCsv([buildContactRow(), buildContactRow()], { kind: 'contacts' });
    await seed.importRecords('contacts', csv);
    const again = await owner.post('/api/import/contacts', { data: { csv } });
    expect(again.status()).toBe(422);
    expect((await again.json()).preview.errorCount).toBe(2);
  });

  test('a document with a problem means no documents are imported', async ({ owner }) => {
    const good = buildDocumentRow();
    const csv = buildImportCsv([good, buildDocumentRow({ location: '' })], { kind: 'documents' });
    const res = await owner.post('/api/import/documents', { data: { csv } });
    expect(res.status()).toBe(422);
    expect((await res.json()).preview.rows[1].errors).toEqual([{ column: 'Where the original is', message: 'Say where the original is kept' }]);
    const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
    expect(vault.documents.some((d) => d.title === good.title)).toBe(false);
  });

  test.describe('importing only the rows that are ready', () => {
    test('saves the ready rows and reports each skipped one with its problems @smoke', async ({ owner, seed }) => {
      const good = [buildImportRow(), buildImportRow()];
      const bad = buildImportRow({ value: '-5' });
      const csv = buildImportCsv([good[0], bad, good[1]]);
      const result = await seed.importReady('assets', csv);

      expect(result.imported).toBe(2);
      expect(result.skipped).toEqual([{
        row: 3,
        values: expect.objectContaining({ name: bad.name, value: '-5' }),
        errors: [{ column: 'Value', message: 'Enter debts as a positive amount owed, without a minus sign' }],
      }]);
      const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
      const names = vault.assets.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining([good[0].name, good[1].name]));
      expect(names).not.toContain(bad.name);
    });

    test('the skipped rows, once fixed, import on their own without clashing with the rest', async ({ seed }) => {
      const good = buildImportRow();
      const bad = buildImportRow({ country: 'Narnia' });
      await seed.importReady('assets', buildImportCsv([good, bad]));
      const [fixed] = await seed.importCsv(buildImportCsv([{ ...bad, country: 'US' }]));
      expect(fixed.name).toBe(bad.name);
    });

    test('a debt secured on a skipped row is skipped too, and says why', async ({ seed }) => {
      const house = buildImportRow({ name: `House ${uid()}`, category: 'Property', country: 'UK', value: 'a lot' });
      const mortgage = buildImportRow({ name: `Mortgage ${uid()}`, category: 'Mortgage', country: 'UK', securedAgainst: house.name });
      const result = await seed.importReady('assets', buildImportCsv([buildImportRow(), house, mortgage]));
      expect(result.imported).toBe(1);
      expect(result.skipped.map((r) => [r.row, r.errors.map((e) => e.column)])).toEqual([[3, ['Value']], [4, ['Secured against']]]);
    });

    test('with no ready rows, nothing is imported', async ({ owner }) => {
      const bad = buildImportRow({ value: '' });
      const res = await owner.post('/api/import/assets', { data: { csv: buildImportCsv([bad]), skipInvalid: true } });
      expect(res.status()).toBe(422);
      expect((await res.json()).error).toBe('Nothing was imported: no row is ready. Fix the rows with problems and try again.');
      const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
      expect(vault.assets.some((a) => a.name === bad.name)).toBe(false);
    });

    test('a file that cannot be read is still refused as a whole', async ({ owner }) => {
      const res = await owner.post('/api/import/assets', { data: { csv: 'Date,Amount\n2026-01-01,3\n', skipInvalid: true } });
      expect(res.status()).toBe(422);
      expect((await res.json()).preview.fileErrors[0]).toMatch(/missing the columns/);
    });

    test('skipInvalid must be true or false', async ({ owner }) => {
      const res = await owner.post('/api/import/assets', { data: { csv: buildImportCsv([buildImportRow()]), skipInvalid: 'yes' } });
      expect(res.status()).toBe(400);
      expect((await res.json()).error).toBe('"skipInvalid" must be true or false');
    });

    test('works the same for contacts', async ({ seed }) => {
      const result = await seed.importReady('contacts', buildImportCsv([buildContactRow(), buildContactRow({ role: 'Astronaut' })], { kind: 'contacts' }));
      expect(result.imported).toBe(1);
      expect(result.skipped[0].errors[0].column).toBe('Role');
    });
  });

  test.describe('family guide steps', () => {
    test('import in order, naming a contact already in HeirFolder @smoke', async ({ owner, seed }) => {
      const first = buildStepRow({ order: '50', contact: 'Priya Shah' });
      const second = buildStepRow();
      const ids = await seed.importRecords('steps', buildImportCsv([first, second], { kind: 'steps' }));
      const vault = (await (await owner.get('/api/vault')).json()) as VaultData;
      const [a, b] = ids.map((id) => vault.guideSteps.find((s) => s.id === id)!);
      expect(a).toMatchObject({ title: first.title, order: 50, contactId: SEED.ukLawyer, detail: 'Do this first.' });
      expect(b.title).toBe(second.title);
      expect(b.order).toBe(51);
    });

    test('a step with a problem means no steps are imported, unless the rest are imported on their own', async ({ owner, seed }) => {
      const good = buildStepRow();
      const csv = buildImportCsv([good, buildStepRow({ contact: `Nobody ${uid()}` })], { kind: 'steps' });
      expect((await owner.post('/api/import/steps', { data: { csv } })).status()).toBe(422);
      const result = await seed.importReady('steps', csv);
      expect(result.imported).toBe(1);
      expect(result.skipped[0].errors[0].message).toMatch(/Import or add contacts first/);
    });
  });
});
