import { request as apiRequest, type APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures';
import { BASE_URL, STORAGE_STATE } from '../support/constants';

/**
 * These tests change settings every other test relies on, so they run last, one at a
 * time (see playwright.config.ts), and put everything back afterwards.
 */
test.describe.configure({ mode: 'serial' });

let owner: APIRequestContext;
let original: { rates: unknown; settings: unknown };

test.beforeAll(async () => {
  owner = await apiRequest.newContext({ baseURL: BASE_URL, storageState: STORAGE_STATE.owner });
  const vault = await (await owner.get('/api/vault')).json();
  original = { rates: vault.rates, settings: vault.settings };
});

test.afterAll(async () => {
  if (!owner) return; // beforeAll never got a session, so there is nothing to restore.
  expect((await owner.put('/api/rates', { data: original.rates })).ok()).toBeTruthy();
  expect((await owner.put('/api/settings', { data: original.settings })).ok()).toBeTruthy();
  await owner.dispose();
});

test('old exchange rates are flagged, and updating them clears the warning', async ({ page, overview }) => {
  await page.request.put('/api/rates', { data: { asOf: '2026-09-01', usdTo: { USD: '1', GBP: '0.79', COP: '4000' } } });
  await overview.goto();
  await expect(overview.ratesStaleNotice).toContainText('Last updated 2026-09-01');

  await overview.ratesStaleNotice.getByRole('link', { name: 'Update rates' }).click();
  await page.getByLabel('Rates as of').fill('2026-12-01');
  await page.getByLabel('GBP per 1 USD').fill('0.80');
  await page.getByRole('button', { name: 'Save rates' }).click();
  await expect(page.getByRole('status')).toHaveText('Exchange rates saved.');

  await overview.goto();
  await expect(overview.ratesStaleNotice).toBeHidden();
});

test('rates are validated in the form', async ({ page }) => {
  await page.goto('/#/settings');
  await page.getByLabel('COP per 1 USD').fill('four thousand');
  await page.getByRole('button', { name: 'Save rates' }).click();
  await expect(page.locator('#rates-form [data-field="COP"] .error')).toHaveText(/Invalid exchange rate/);
});

test('switching the reporting currency to pounds converts every total', async ({ page, overview }) => {
  await page.goto('/#/settings');
  await page.getByLabel('Show totals in').selectOption('GBP');
  await page.getByRole('button', { name: 'Save settings' }).click();
  // Wait for the save to finish: navigating away mid-save would race the app's own redirect.
  await expect(page.getByRole('status')).toHaveText('Settings saved.');
  await overview.goto();
  await expect(overview.netWorth).toContainText('£');
  await expect(page.getByText('All values in GBP')).toBeVisible();
});
