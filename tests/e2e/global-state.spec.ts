import { request as apiRequest, type APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures';
import { LoginPage, SettingsPage } from '../pages';
import { buildAsset, uid } from '../data/factories';
import { BASE_URL, DEMO_PROFILE, FAKE_RATES_ORIGIN, PASSPHRASES, STORAGE_STATE } from '../support/constants';
import { frankfurterRows, ratesRows, type RateScenario } from '../support/fake-rates-server';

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

test('an item in a new currency is left out of totals until it has a rate, then counts', async ({ page, overview }) => {
  // Totals in US dollars (an earlier test switched them to pounds).
  expect((await owner.put('/api/settings', { data: original.settings })).ok()).toBeTruthy();
  const before = (await (await owner.get('/api/summary')).json()).assetsMinor as number;
  // CHF 790.00 at 0.79 per USD = $1,000.00
  const created = await owner.post('/api/assets', {
    data: buildAsset({ name: `Zurich savings ${uid()}`, category: 'savings', country: 'CH', currency: 'CHF', valueMinor: 790_00 }),
  });
  expect(created.status()).toBe(201);
  const item = await created.json();
  try {

    await overview.goto();
    await expect(overview.missingRatesNotice).toContainText('No exchange rate for CHF.');
    await expect(overview.missingRatesNotice.getByRole('link', { name: item.name })).toBeVisible();
    await expect(overview.countryTable.getByRole('row', { name: /Switzerland/ })).toBeVisible();

    await overview.missingRatesNotice.getByRole('link', { name: 'Add rates' }).click();
    await page.getByLabel('CHF per 1 USD').fill('0.79');
    await page.getByRole('button', { name: 'Save rates' }).click();
    await expect(page.getByRole('status')).toHaveText('Exchange rates saved.');

    await overview.goto();
    await expect(overview.missingRatesNotice).toBeHidden();
    const after = (await (await owner.get('/api/summary')).json()).assetsMinor as number;
    expect(after - before).toBe(1_000_00);
  } finally {
    await owner.delete(`/api/assets/${item.id}`);
  }
});

test('a rate can be added for a currency before anything uses it, then totals switch to it', async ({ page, overview }) => {
  await page.goto('/#/settings');
  const reporting = page.getByLabel('Show totals in', { exact: true });
  await expect(reporting.locator('option', { hasText: 'EUR' })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Filter add a currency list' }).fill('euro');
  await page.getByLabel('Add a currency', { exact: true }).selectOption('EUR');
  await page.getByRole('button', { name: 'Save rates' }).click();
  await expect(page.locator('#rates-form [data-field="addRate"] .error')).toHaveText('Enter how many EUR one US dollar buys');
  await page.getByLabel('Its rate per 1 USD').fill('0.92');
  await page.getByRole('button', { name: 'Save rates' }).click();
  await expect(page.getByRole('status')).toHaveText('Exchange rates saved.');

  await expect(page.getByLabel('EUR per 1 USD')).toHaveValue('0.92');
  await reporting.selectOption('EUR');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status')).toHaveText('Settings saved.');
  await overview.goto();
  await expect(page.getByText('All values in EUR')).toBeVisible();
  await expect(overview.netWorth).toContainText('€');
  expect((await owner.put('/api/settings', { data: original.settings })).ok()).toBeTruthy();
});

test('amounts can be written 1.234,56: shown, typed and imported that way', async ({ page, overview, assetForm, assetDetail }) => {
  await page.goto('/#/settings');
  await page.getByLabel('Write amounts as').selectOption({ label: '1.234.567,89' });
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status')).toHaveText('Settings saved.');
  const ids: string[] = [];
  try {
    await overview.goto();
    // Dots for thousands, a comma before the cents (earlier tests changed the rates, so not an exact figure).
    await expect(overview.netWorth).toHaveText(/\$\d{1,3}(\.\d{3})+,\d{2}$/);

    await assetForm.gotoNew();
    const name = `Cuenta en pesos ${uid()}`;
    await assetForm.fill({ name, category: 'Savings', country: '🇨🇴 Colombia', institution: 'Banco Andino', value: '12.000.000,50' });
    await assetForm.submitAdd.click();
    await expect(assetDetail.heading).toHaveText(name);
    ids.push(page.url().split('/').pop()!);
    await expect(assetDetail.detail('Value')).toContainText('COP 12.000.001');
    await expect(assetDetail.detail('Your share in USD')).toHaveText('$3.000,00');

    // Editing shows the amount the same way, ready to change.
    await page.goto(`/#/assets/${ids[0]}/edit`);
    await expect(assetForm.field('value')).toHaveValue('12000000,50');
    await assetForm.fill({ value: '1,234.56' });
    await assetForm.submitSave.click();
    await expect(assetForm.errorFor('value')).toHaveText('Enter an amount like 1.234,56');
  } finally {
    for (const id of ids) await owner.delete(`/api/assets/${id}`);
    expect((await owner.put('/api/settings', { data: { ...(original.settings as object), numberStyle: 'dot' } })).ok()).toBeTruthy();
  }
});

test('totals can be shown in yen, without decimals', async ({ page, overview }) => {
  expect((await owner.put('/api/rates', { data: { ...(original.rates as object), usdTo: { ...(original.rates as { usdTo: object }).usdTo, JPY: '150' } } })).ok()).toBeTruthy();
  await page.goto('/#/settings');
  await page.getByLabel('Show totals in').selectOption('JPY');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status')).toHaveText('Settings saved.');
  await overview.goto();
  await expect(overview.netWorth).toContainText(/¥[\d,]+$/);
  expect((await owner.put('/api/settings', { data: original.settings })).ok()).toBeTruthy();
});

/**
 * Automatic exchange rates. The server fetches from an offline fake of the rate service
 * (tests/support/fake-rates-server.ts); each test tells the fake what to answer.
 */
test.describe('automatic exchange rates', () => {
  const SEEDED = { asOf: '2026-11-28', usdTo: { USD: '1', GBP: '0.79', COP: '4000' } };
  const fresh = { status: 200, body: frankfurterRows('2026-11-30', 0.7421, 3876.123456789) };
  let fakeRates: APIRequestContext;

  const answer = async (scenario: RateScenario) =>
    expect((await fakeRates.put('/__scenario', { data: scenario })).ok()).toBeTruthy();
  const hits = async (): Promise<number> => (await (await fakeRates.get('/__hits')).json()).hits;

  test.beforeAll(async () => {
    fakeRates = await apiRequest.newContext({ baseURL: FAKE_RATES_ORIGIN });
  });
  test.beforeEach(async () => {
    expect((await owner.put('/api/rates', { data: SEEDED })).ok()).toBeTruthy();
  });
  test.afterAll(async () => {
    await fakeRates.delete('/__scenario');
    await fakeRates.dispose();
  });

  test('signing in as the owner fetches newer rates', async ({ browser }) => {
    await answer(fresh);
    // A brand-new browser with no session, so the real sign-in runs.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const login = new LoginPage(page);
    await login.goto();
    await login.unlock(PASSPHRASES.owner);
    await expect(page.getByText('using exchange rates from 2026-11-30')).toBeVisible();

    const settings = new SettingsPage(page);
    await settings.goto();
    await expect(settings.gbpRate).toHaveValue('0.7421');
    await expect(settings.copRate).toHaveValue('3876.123457'); // rounded to 6 places
    await expect(settings.ratesAsOf).toHaveValue('2026-11-30');
    await expect(settings.autoRatesStatus).toHaveText(`Updated from ${new URL(FAKE_RATES_ORIGIN).host} with rates from 2026-11-30.`);
    await context.close();
  });

  test('sign-in still works when the rate service is down, and keeps the saved rates', async ({ browser }) => {
    await answer({ status: 503, body: { message: 'maintenance' } });
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const login = new LoginPage(page);
    await login.goto();
    await login.unlock(PASSPHRASES.owner);
    await expect(page.getByText('using exchange rates from 2026-11-28')).toBeVisible();

    const settings = new SettingsPage(page);
    await settings.goto();
    await expect(settings.gbpRate).toHaveValue('0.79');
    await expect(settings.autoRates).toHaveClass(/warning/);
    await expect(settings.autoRatesStatus).toContainText("Couldn't update rates: The rate service answered with an error (HTTP 503)");
    await expect(settings.autoRatesStatus).toContainText('saved rates from 2026-11-28 are still in use');
    await context.close();
  });

  test('fetches a rate for every currency in use, and names one the service lacks', async ({ settings }) => {
    const ids: string[] = [];
    for (const [currency, country] of [['EUR', 'FR'], ['XCG', 'CW']]) {
      const res = await owner.post('/api/assets', { data: buildAsset({ name: `Rates ${currency} ${uid()}`, country, currency, valueMinor: 100_00 }) });
      expect(res.status()).toBe(201);
      ids.push((await res.json()).id);
    }
    try {
      await answer({ status: 200, body: ratesRows('2026-11-30', { GBP: 0.7421, COP: 3876, EUR: 0.9213, CHF: 0.88 }) });
      const res = await owner.post('/api/rates/refresh');
      const { status, rates } = await res.json();
      // Asked for exactly the currencies in use, not every currency the service has.
      expect((await (await fakeRates.get('/__hits')).json()).lastQuotes).toEqual(['COP', 'EUR', 'GBP', 'XCG']);
      expect(rates).toEqual({ asOf: '2026-11-30', usdTo: { USD: '1', GBP: '0.7421', COP: '3876', EUR: '0.9213' } });
      expect(status).toMatchObject({ state: 'updated', missing: ['XCG'] });

      await settings.goto();
      await expect(settings.autoRates).toHaveClass(/warning/);
      await expect(settings.autoRatesStatus).toContainText('has no rate for XCG: type it in under Exchange rates');
    } finally {
      for (const id of ids) await owner.delete(`/api/assets/${id}`);
    }
  });

  test('a slow rate service does not hold up sign-in for long', async ({ browser }) => {
    await answer({ ...fresh, delayMs: 10_000 });
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const login = new LoginPage(page);
    await login.goto();
    const started = Date.now();
    await login.unlock(PASSPHRASES.owner);
    await expect(page.getByTestId('role-badge')).toHaveText('Owner');
    expect(Date.now() - started).toBeLessThan(8_000); // the test server gives up after 2 seconds
    await expect(page.getByText('using exchange rates from 2026-11-28')).toBeVisible();
    await context.close();
  });

  test('"Update rates now" fetches on demand', async ({ settings, page }) => {
    await answer(fresh);
    await settings.goto();
    await settings.updateRatesNow.click();
    await expect(page.getByRole('status')).toHaveText('Exchange rates updated.');
    await expect(settings.gbpRate).toHaveValue('0.7421');

    await settings.updateRatesNow.click();
    await expect(page.getByRole('status')).toHaveText('Exchange rates are already up to date.');
  });

  test('API: refresh reports each outcome and never overwrites with older or bad data', async () => {
    await answer(fresh);
    let res = await owner.post('/api/rates/refresh');
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({
      status: { state: 'updated' },
      rates: { asOf: '2026-11-30', usdTo: { USD: '1', GBP: '0.7421', COP: '3876.123457' } },
    });

    // Rates typed in by hand for a later date win over the service's.
    expect((await owner.put('/api/rates', { data: { ...SEEDED, asOf: '2026-12-01' } })).ok()).toBeTruthy();
    res = await owner.post('/api/rates/refresh');
    expect(await res.json()).toMatchObject({ status: { state: 'current' }, rates: { asOf: '2026-12-01', usdTo: SEEDED.usdTo } });

    await answer({ status: 200, body: frankfurterRows('2026-12-02', 0.7, 3800) }); // after the server's "today"
    res = await owner.post('/api/rates/refresh');
    expect((await res.json()).status).toMatchObject({ state: 'failed', message: expect.stringContaining('in the future') });

    // An answer without a single currency asked for is a failure (one missing currency is not).
    await answer({ status: 200, body: '[]' });
    res = await owner.post('/api/rates/refresh');
    expect((await res.json()).status).toMatchObject({ state: 'failed', message: expect.stringContaining("didn't include COP, GBP") });

    const status = await (await owner.get('/api/rates/status')).json();
    expect(status).toMatchObject({ state: 'failed', source: new URL(FAKE_RATES_ORIGIN).host });
    expect((await (await owner.get('/api/vault')).json()).rates.asOf).toBe('2026-12-01');
  });

  test('signing in as family does not fetch rates', async () => {
    // Start with no cookies: this project's default storage state is the shared owner session, and
    // signing in from a browser that already has a session ends that session.
    const family = await apiRequest.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
    const before = await hits();
    expect((await family.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: PASSPHRASES.family } })).ok()).toBeTruthy();
    expect(await hits()).toBe(before);
    await family.delete('/api/session');
    await family.dispose();
  });
});
