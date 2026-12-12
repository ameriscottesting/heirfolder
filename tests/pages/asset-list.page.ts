import type { Locator, Page } from '@playwright/test';

export class AssetListPage {
  readonly addButton: Locator;
  readonly search: Locator;
  readonly countryFilter: Locator;
  readonly typeFilter: Locator;
  readonly showClosed: Locator;
  readonly table: Locator;
  readonly resultCount: Locator;

  constructor(readonly page: Page) {
    this.addButton = page.getByRole('link', { name: 'Add item' });
    this.search = page.getByRole('searchbox', { name: 'Search' });
    this.countryFilter = page.getByRole('combobox', { name: 'Country' });
    this.typeFilter = page.getByRole('combobox', { name: 'Type' });
    this.showClosed = page.getByRole('checkbox', { name: 'Show closed' });
    this.table = page.getByRole('table', { name: 'Assets and debts' });
    this.resultCount = page.getByTestId('result-count');
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/assets');
    await this.table.waitFor();
  }

  /** Data rows only (skips the header row). */
  get rows(): Locator {
    return this.table.locator('tbody tr');
  }

  row(name: string): Locator {
    return this.rows.filter({ has: this.page.getByRole('link', { name, exact: true }) });
  }

  async open(name: string): Promise<void> {
    await this.table.getByRole('link', { name, exact: true }).click();
  }
}
