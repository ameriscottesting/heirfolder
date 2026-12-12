import { test, expect } from '../fixtures';

/**
 * Exact figures for the untouched demo data. This project runs before anything else
 * changes the data, so these numbers are deterministic.
 */
test.describe('Overview with the demo data @smoke', () => {
  test.beforeEach(async ({ overview }) => overview.goto());

  test('shows the headline totals', async ({ overview }) => {
    await expect(overview.netWorth).toContainText('$628,104.43');
    await expect(overview.totalAssets).toContainText('$742,028.48');
    await expect(overview.totalLiabilities).toContainText('$113,924.05');
    await expect(overview.payoutsOnDeath).toContainText('$500,000.00');
  });

  test('breaks totals down by country', async ({ overview }) => {
    await expect(overview.countryRow('United States')).toContainText('$191,250.00');
    await expect(overview.countryRow('United Kingdom')).toContainText('$268,354.43');
    await expect(overview.countryRow('Colombia')).toContainText('$168,500.00');
  });

  test('lists the items that are overdue for review', async ({ overview }) => {
    await expect(overview.reviewNotice).toContainText('2 items need reviewing');
    await expect(overview.reviewNotice.getByRole('link')).toHaveText(['Workplace pension', 'Term life insurance']);
    await expect(overview.ratesStaleNotice).toBeHidden();
  });

  test('the UI agrees with the API', async ({ overview, page }) => {
    const summary = await (await page.request.get('/api/summary')).json();
    expect(summary.netWorthMinor).toBe(628_104_43);
    await expect(overview.netWorth).toContainText('628,104.43');
  });
});
