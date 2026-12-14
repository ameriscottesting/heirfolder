import type { Locator, Page } from '@playwright/test';

export class OverviewPage {
  readonly netWorth: Locator;
  readonly totalAssets: Locator;
  readonly totalLiabilities: Locator;
  readonly payoutsOnDeath: Locator;
  readonly reviewNotice: Locator;
  readonly ratesStaleNotice: Locator;
  readonly missingRatesNotice: Locator;
  readonly countryTable: Locator;

  constructor(readonly page: Page) {
    this.netWorth = page.getByTestId('net-worth');
    this.totalAssets = page.getByTestId('total-assets');
    this.totalLiabilities = page.getByTestId('total-liabilities');
    this.payoutsOnDeath = page.getByTestId('payouts-on-death');
    this.reviewNotice = page.getByTestId('needs-review');
    this.ratesStaleNotice = page.getByTestId('rates-stale');
    this.missingRatesNotice = page.getByTestId('missing-rates');
    this.countryTable = page.getByRole('table', { name: 'Totals by country' });
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/overview');
    await this.netWorth.waitFor();
  }

  countryRow(countryName: string): Locator {
    return this.countryTable.getByRole('row').filter({ has: this.page.getByRole('rowheader', { name: countryName }) });
  }
}
