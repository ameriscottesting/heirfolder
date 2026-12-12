import { expect, type Locator, type Page } from '@playwright/test';

export class SettingsPage {
  readonly gbpRate: Locator;
  readonly copRate: Locator;
  readonly ratesAsOf: Locator;
  /** The panel saying how the last automatic rate update went. */
  readonly autoRates: Locator;
  readonly autoRatesStatus: Locator;
  readonly updateRatesNow: Locator;

  constructor(readonly page: Page) {
    this.gbpRate = page.getByLabel('GBP per 1 USD');
    this.copRate = page.getByLabel('COP per 1 USD');
    this.ratesAsOf = page.getByLabel('Rates as of');
    this.autoRates = page.getByTestId('rates-auto');
    this.autoRatesStatus = page.getByTestId('rates-auto-status');
    this.updateRatesNow = page.getByRole('button', { name: 'Update rates now' });
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/settings');
    await expect(this.gbpRate).toBeVisible();
  }
}
