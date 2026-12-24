import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { buildProfile, buildVersion1Vault } from '../data/factories';
import { NO_SESSION } from '../support/constants';

/**
 * "Open a vault file" on the computer: a vault copied over by hand from another computer or phone.
 * The phone's version of this screen is tested in tests/local/serverless.spec.ts.
 */

test.use({ storageState: NO_SESSION });

async function fillForm(page: Page, input: { file: string; name: string; passphrase: string }): Promise<void> {
  await page.getByLabel('Vault file').setInputFiles({ name: 'copied.kinfolio.json', mimeType: 'application/json', buffer: Buffer.from(input.file) });
  await page.getByLabel('Name', { exact: true }).fill(input.name);
  await page.getByLabel('Passphrase').fill(input.passphrase);
  await page.getByRole('button', { name: 'Open vault' }).click();
}

test('a vault from before family passphrases had names: open it, then confirm the family one @smoke', async ({ page, loginPage, shell, familySettings, tempProfiles }) => {
  const profile = buildProfile();
  await loginPage.open();
  await page.getByRole('button', { name: 'Open a vault file' }).click();
  await fillForm(page, { file: await buildVersion1Vault(profile), name: profile.name, passphrase: profile.ownerPassphrase });
  await expect(shell.roleBadge).toHaveText('Owner');
  await expect(shell.profileName).toHaveText(profile.name);
  const session = (await (await page.request.get('/api/session')).json()) as { profile: { id: string } };
  tempProfiles.track({ ...profile, id: session.profile.id });

  await familySettings.goto();
  const old = familySettings.item('Family passphrase');
  await expect(old).toContainText('Set when this vault was made.');

  // The passphrase typed must be the one the vault was made with.
  await old.getByRole('button', { name: 'Name and confirm' }).click();
  await expect(old.getByLabel('The family passphrase')).toHaveAttribute('type', 'password');
  await old.getByLabel('Who is it for?').fill('Sister');
  await old.getByLabel('The family passphrase').fill('not-the-family-passphrase');
  await old.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('#rename-family-family-passphrase-error')).not.toBeEmpty();

  await old.getByLabel('The family passphrase').fill(profile.familyPassphrase);
  await old.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(shell.flash).toHaveText('Confirmed the family passphrase for Sister.');
  await expect(familySettings.names()).toHaveText(['Sister']);
  await expect(familySettings.item('Sister').getByRole('button', { name: 'Rename' })).toBeVisible();

  await shell.lockButton.click();
  await loginPage.chooseProfile(profile.name);
  await loginPage.unlock(profile.familyPassphrase);
  await expect(shell.roleBadge).toHaveText('Family · read only');
});

test('a wrong file or passphrase is explained on its field, and no profile is added', async ({ page, loginPage }) => {
  const profile = buildProfile();
  await loginPage.open();
  await page.getByRole('button', { name: 'Open a vault file' }).click();

  await page.getByRole('button', { name: 'Open vault' }).click();
  await expect(page.locator('#open-vault-vault-error')).toHaveText('Choose a vault file');
  await expect(page.locator('#open-vault-passphrase-error')).toHaveText('Enter a passphrase for this vault');

  await fillForm(page, { file: '{"shopping":"milk"}', name: profile.name, passphrase: profile.ownerPassphrase });
  await expect(page.locator('#open-vault-vault-error')).toHaveText('This is not an HeirFolder vault file');

  await fillForm(page, { file: await buildVersion1Vault(profile), name: profile.name, passphrase: 'not-the-right-passphrase' });
  await expect(page.locator('#open-vault-passphrase-error')).toHaveText('That passphrase does not open this vault');

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(loginPage.tiles.first()).toBeVisible();
  await expect(loginPage.tile(profile.name)).toHaveCount(0);
});
