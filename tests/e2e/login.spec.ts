import { test, expect } from '../fixtures';
import { PASSPHRASES } from '../support/constants';

// These tests start signed out.
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Unlocking the vault', () => {
  test.beforeEach(async ({ loginPage }) => loginPage.goto());

  test('the owner lands on the overview @smoke', async ({ loginPage, shell, page }) => {
    await loginPage.unlock(PASSPHRASES.owner);
    await expect(shell.roleBadge).toHaveText('Owner');
    await expect(page).toHaveURL(/#\/overview$/);
    await expect(shell.heading).toHaveText('Overview');
    await expect(page).toHaveTitle('Overview · HeirFolder');
    await expect(shell.profileName).toHaveText('Demo');
  });

  test('family lands on the guide, read only @smoke', async ({ loginPage, shell, page }) => {
    await loginPage.unlock(PASSPHRASES.family);
    await expect(shell.roleBadge).toHaveText('Family · read only');
    await expect(page).toHaveURL(/#\/guide$/);
  });

  test('a wrong passphrase shows an error on the field', async ({ loginPage, page }) => {
    await loginPage.unlock('definitely-wrong');
    await expect(loginPage.errorSummary).toHaveText('That passphrase is not correct');
    await expect(loginPage.passphrase).toHaveAttribute('aria-invalid', 'true');
    await expect(loginPage.passphrase).toBeFocused();
    await expect(page).not.toHaveURL(/overview|guide/);
  });

  test('the passphrase is masked and can be submitted with Enter', async ({ loginPage, shell }) => {
    await expect(loginPage.passphrase).toHaveAttribute('type', 'password');
    await loginPage.passphrase.fill(PASSPHRASES.family);
    await loginPage.passphrase.press('Enter');
    await expect(shell.roleBadge).toBeVisible();
  });

  test('locking returns to the profile tiles and data is no longer reachable', async ({ loginPage, shell, page }) => {
    await loginPage.unlock(PASSPHRASES.family);
    await expect(shell.roleBadge).toBeVisible();
    await shell.lockButton.click();
    await expect(loginPage.tile('Demo')).toBeVisible();

    await page.goBack();
    await expect(loginPage.tile('Demo')).toBeVisible();
    expect((await page.request.get('/api/vault')).status()).toBe(401);
  });

  test('a deep link while signed out asks for a profile first', async ({ page, loginPage }) => {
    await page.goto('/#/assets/asset-uk-flat');
    await expect(loginPage.tile('Demo')).toBeVisible();
    await expect(page.getByText('Manchester flat')).toHaveCount(0);
  });
});
