import { test, expect } from '../fixtures';
import { buildAsset, buildContact, uid } from '../data/factories';

test.describe('Contacts', () => {
  test('add a contact, with email validation', async ({ page, ownerApi, shell }) => {
    const name = `Lucía Gómez ${uid()}`;
    await page.goto('/#/contacts/new');
    await page.getByLabel('Name').fill(name);
    await page.getByLabel('Role').selectOption({ label: 'Accountant' });
    await page.getByLabel('Country', { exact: true }).selectOption({ label: '🇨🇴 Colombia' });
    await page.getByLabel('Email').fill('lucia@');
    await page.getByRole('button', { name: 'Add contact' }).click();
    await expect(page.locator('[data-field="email"] .error')).toHaveText('Enter a valid email address');

    await page.getByLabel('Email').fill('lucia@example.co');
    await page.getByRole('button', { name: 'Add contact' }).click();
    await expect(shell.flash).toHaveText(`Added ${name}.`);
    const colombia = page.getByRole('list', { name: 'Contacts in 🇨🇴 Colombia' });
    await expect(colombia.getByRole('listitem').filter({ hasText: name })).toContainText('Accountant');

    const created = (await ownerApi.vault()).contacts.find((c) => c.name === name)!;
    ownerApi.track('/api/contacts', created.id);
  });

  test('a linked contact cannot be deleted', async ({ page, ownerApi }) => {
    const contact = await ownerApi.createContact(buildContact());
    await ownerApi.createAsset(buildAsset({ contactIds: [contact.id] }));
    await page.goto(`/#/contacts/${contact.id}/edit`);
    await page.getByRole('button', { name: 'Delete this contact' }).click();
    await page.getByRole('button', { name: 'Yes, delete' }).click();
    await expect(page.locator('.delete-control').getByRole('alert')).toHaveText(/linked to 1 item/);
  });
});

test.describe('Documents', () => {
  test('add a document that needs an apostille', async ({ page, ownerApi }) => {
    const title = `Marriage certificate ${uid()}`;
    await page.goto('/#/documents/new');
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Type').selectOption({ label: 'Marriage certificate' });
    await page.getByLabel('Where the original is kept').fill('Fireproof box');
    await page.getByLabel(/Needs an apostille/).check();
    await page.getByRole('button', { name: 'Add document' }).click();

    const row = page.getByRole('table', { name: 'Documents' }).getByRole('row').filter({ hasText: title });
    await expect(row).toContainText('Needed');
    const created = (await ownerApi.vault()).documents.find((d) => d.title === title)!;
    ownerApi.track('/api/documents', created.id);
  });
});
