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

  test('when the session ends while a page is open, the next page asks to unlock again', async ({ loginPage, shell, page }) => {
    await loginPage.unlock(PASSPHRASES.owner);
    await expect(shell.heading).toHaveText('Overview');
    // What a 15-minute pause does, without the wait: the server forgets the session.
    expect((await page.request.delete('/api/session')).ok()).toBe(true);
    await shell.navigateTo('Contacts');
    await expect(loginPage.tile('Demo')).toBeVisible();
    await expect(shell.roleBadge).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Contacts' })).toHaveCount(0);
  });

  test('an address that doesn\'t exist says so, with a way back', async ({ loginPage, shell, page }) => {
    await loginPage.unlock(PASSPHRASES.family);
    await expect(shell.roleBadge).toBeVisible();
    await page.goto('/#/no-such-page');
    await expect(shell.heading).toHaveText('Page not found');
    await page.getByRole('link', { name: 'Go to the family guide' }).click();
    await expect(shell.heading).toHaveText('Family guide');
  });
});
