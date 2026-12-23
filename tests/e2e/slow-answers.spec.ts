import { expect, test } from '../fixtures';
import { BASE_URL } from '../support/constants';
import { startHoldingProxy } from '../support/holding-proxy';

/**
 * One answer that gets stuck mustn't hold up the next page. Edge and Chrome used to make the second
 * request for the vault wait behind a stuck first one for 20 seconds.
 */
test('a stuck request doesn\'t delay opening the overview', async ({ page, shell }) => {
  const proxy = await startHoldingProxy(BASE_URL);
  try {
    await page.goto(`${proxy.url}/#/settings`);
    await expect(shell.heading).toHaveText('Settings');

    const held = proxy.holdNext('/api/vault');
    await shell.navigateTo('Contacts');
    await held;
    await shell.navigateTo('Overview');
    await expect(shell.heading).toHaveText('Overview', { timeout: 5_000 });
  } finally {
    await proxy.close();
  }
});
