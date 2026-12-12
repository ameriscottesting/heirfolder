import { expect, test as setup } from '@playwright/test';
import { LoginPage } from './pages';
import { PASSPHRASES, STORAGE_STATE } from './support/constants';

/**
 * Sign in once per role through the real login page and save the session cookie.
 * Every other test starts already signed in, which keeps them fast and focused.
 */
setup('sign in as the owner', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.unlock(PASSPHRASES.owner);
  await expect(page.getByTestId('role-badge')).toHaveText('Owner');
  await page.context().storageState({ path: STORAGE_STATE.owner });
});

setup('sign in as family', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.unlock(PASSPHRASES.family);
  await expect(page.getByTestId('role-badge')).toHaveText('Family · read only');
  await page.context().storageState({ path: STORAGE_STATE.family });
});
