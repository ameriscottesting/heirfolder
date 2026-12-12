import { readFile } from 'node:fs/promises';
import { test, expect } from '../fixtures';
import { buildAsset, buildContact, buildContactRow, buildDocumentRow, buildImportCsv, buildImportRow, uid } from '../data/factories';
import { IMPORT_COLUMNS, parseCsv } from '../../src/shared/import';
import type { KinfolioApi } from '../support/api-client';
import { STORAGE_STATE } from '../support/constants';

/** Items imported through the UI are found by name and deleted after the test. */
async function cleanUpImported(ownerApi: KinfolioApi, names: string[]): Promise<void> {
  const { assets } = await ownerApi.vault();
  await ownerApi.trackAssets(assets.filter((a) => names.includes(a.name)).map((a) => a.id));
}

test.describe('Importing from a spreadsheet', () => {
  test('the template downloads with every column', async ({ importPage }) => {
    await importPage.goto();
    const [download] = await Promise.all([importPage.page.waitForEvent('download'), importPage.templateLink.click()]);
    expect(download.suggestedFilename()).toBe('kinfolio-assets-template.csv');
    const text = await readFile(await download.path(), 'utf8');
    expect(parseCsv(text)[0].cells).toEqual(IMPORT_COLUMNS.assets.map((c) => c.header));

    await importPage.columnHelp.click();
    await expect(importPage.page.getByRole('table', { name: 'Template columns' })).toContainText('Last 4 digits only');
  });

  test('a property and its mortgage, previewed then imported @smoke', async ({ assetList, assetDetail, importPage, ownerApi, shell }) => {
    const house = `Lake house ${uid()}`;
    const mortgage = `Lake house mortgage ${uid()}`;
    await assetList.goto();
    await assetList.page.getByRole('link', { name: 'Import from spreadsheet' }).click();
    await expect(importPage.heading).toBeVisible();

    await importPage.choose(buildImportCsv([
      buildImportRow({ name: house, category: 'Property', country: 'UK', value: '£320,000', address: '1 Example Lane' }),
      buildImportRow({ name: mortgage, category: 'Mortgage', country: 'UK', value: '150,000', securedAgainst: house }),
    ]));
    await expect(importPage.summary).toHaveText('2 rows are ready to import.');
    await expect(importPage.row(house)).toContainText('Property');
    await expect(importPage.row(house)).toContainText('£320,000.00');
    await expect(importPage.row(mortgage)).toContainText('Ready');

    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 2 items.');
    await cleanUpImported(ownerApi, [house, mortgage]);
    await expect(assetList.row(house)).toContainText('£320,000.00');

    await assetList.open(mortgage);
    await expect(assetDetail.detail('Secured against')).toHaveText(house);
  });

  test('rows with problems are explained and block the import until fixed', async ({ importPage, assetList, ownerApi, shell }) => {
    const good = buildImportRow();
    const overdraft = buildImportRow({ name: `Overdraft ${uid()}`, category: 'Loan', value: '-250' });
    await importPage.goto();
    await importPage.choose(buildImportCsv([good, overdraft, buildImportRow({ valuedOn: '11/15/2026' })]));

    await expect(importPage.summary).toContainText('2 of 3 rows need fixing. Nothing is imported until every row is right');
    await expect(importPage.row(good.name!)).toContainText('Ready');
    await expect(importPage.row(overdraft.name!)).toContainText('Value: Enter debts as a positive amount owed, without a minus sign');
    await expect(importPage.preview.locator('tbody tr').nth(2)).toContainText('Value checked on: Use the date format YYYY-MM-DD');
    await expect(importPage.importButton).toHaveCount(0);

    // Fixed in the spreadsheet and chosen again.
    await importPage.choose(buildImportCsv([good, { ...overdraft, value: '250' }]));
    await expect(importPage.summary).toHaveText('2 rows are ready to import.');
    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 2 items.');
    await cleanUpImported(ownerApi, [good.name!, overdraft.name!]);
    await expect(assetList.row(overdraft.name!)).toBeVisible();
  });

  test('a file that is not a Kinfolio spreadsheet says what is missing', async ({ importPage }) => {
    await importPage.goto();
    await importPage.choose('Date,Description,Amount\n2026-11-01,Coffee,3.50\n', 'bank-statement.csv');
    await expect(importPage.summary).toHaveText('This file can’t be imported yet.');
    await expect(importPage.fileErrors).toContainText('The file is missing the columns "Name", "Type", "Country".');
    await expect(importPage.ignoredColumns).toHaveText('Ignored columns: Date, Description.');
    await expect(importPage.importButton).toHaveCount(0);
  });

  test('an item added since the preview stops the import, and nothing is half-imported', async ({ importPage, ownerApi, page }) => {
    const first = buildImportRow();
    const second = buildImportRow();
    await importPage.goto();
    await importPage.choose(buildImportCsv([first, second]));
    await expect(importPage.importButton).toHaveText('Import 2 items');

    // Someone (or another tab) adds an item with the same name before "Import" is pressed.
    await ownerApi.createAsset(buildAsset({ name: second.name }));

    await importPage.importButton.click();
    await expect(importPage.problem).toHaveText('Nothing was imported. Fix the rows with problems and try again.');
    await expect(importPage.row(second.name!)).toContainText('already in Kinfolio');
    expect((await ownerApi.vault()).assets.some((a) => a.name === first.name)).toBe(false);
    await expect(page).toHaveURL(/#\/assets\/import$/);
  });
});

test.describe('Importing contacts and documents', () => {
  test('contacts from a spreadsheet, then an asset that names one of them', async ({ page, importPage, assetDetail, assetList, ownerApi, shell }) => {
    const notary = buildContactRow({ name: `Notaría Ficticia ${uid()}`, role: 'Notary', country: 'CO', phone: '+57 604 000 0000', email: '' });
    const adviser = buildContactRow({ role: 'Financial advisor' });
    await page.goto('/#/contacts');
    await page.getByRole('link', { name: 'Import from spreadsheet' }).click();
    await expect(importPage.heading).toHaveText('Import contacts');

    await importPage.choose(buildImportCsv([notary, adviser], { kind: 'contacts' }));
    await expect(importPage.summary).toHaveText('2 rows are ready to import.');
    await expect(importPage.row(notary.name)).toContainText('Lawyer');
    await expect(importPage.row(adviser.name)).toContainText('Financial adviser');
    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 2 contacts.');
    const { contacts } = await ownerApi.vault();
    for (const c of contacts.filter((c) => [notary.name, adviser.name].includes(c.name))) ownerApi.track('/api/contacts', c.id);
    await expect(page.getByRole('list', { name: 'Contacts in 🇨🇴 Colombia' })).toContainText(notary.name);

    // An asset in a second file names the new contact.
    const flat = buildImportRow({ name: `Cartagena flat ${uid()}`, category: 'Property', country: 'CO', value: '300,000,000', contacts: notary.name });
    await importPage.goto('assets');
    await importPage.choose(buildImportCsv([flat]));
    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 1 item.');
    await cleanUpImported(ownerApi, [flat.name]);
    await assetList.open(flat.name);
    await expect(assetDetail.contacts).toContainText(notary.name);
  });

  test('an asset naming a contact that is not in Kinfolio explains what to do', async ({ importPage, ownerApi }) => {
    const contact = await ownerApi.createContact(buildContact());
    const row = buildImportRow({ contacts: `${contact.name}; Someone Else` });
    await importPage.goto('assets');
    await importPage.choose(buildImportCsv([row]));
    await expect(importPage.row(row.name)).toContainText('Contacts: No contact called "Someone Else" in Kinfolio. Import or add contacts first, then this file.');
  });

  test('documents from a spreadsheet, with problems fixed first', async ({ page, importPage, shell, ownerApi }) => {
    const will = buildDocumentRow({ type: 'Will', country: 'UK', needsApostille: 'Yes' });
    const passport = buildDocumentRow({ type: 'Passport', location: '' });
    await importPage.goto('documents');
    await importPage.choose(buildImportCsv([will, passport], { kind: 'documents' }));
    await expect(importPage.row(passport.title)).toContainText('Where the original is: Say where the original is kept');
    await expect(importPage.importButton).toHaveCount(0);

    await importPage.choose(buildImportCsv([will, { ...passport, location: 'Desk drawer' }], { kind: 'documents' }));
    await expect(importPage.row(passport.title)).toContainText('Identity');
    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 2 documents.');
    const { documents } = await ownerApi.vault();
    for (const d of documents.filter((d) => [will.title, passport.title].includes(d.title))) ownerApi.track('/api/documents', d.id);
    await expect(page.getByText(will.title)).toBeVisible();
  });
});

test.describe('Importing as family', () => {
  test.use({ storageState: STORAGE_STATE.family });

  for (const kind of ['assets', 'contacts', 'documents']) {
    test(`family members cannot import ${kind}`, async ({ page }) => {
      await page.goto(`/#/${kind}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Import from spreadsheet' })).toHaveCount(0);
      await page.goto(`/#/${kind}/import`);
      await expect(page.getByText('Only the owner can make changes.')).toBeVisible();
    });
  }
});
