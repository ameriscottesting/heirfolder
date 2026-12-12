import { expect, type Locator, type Page } from '@playwright/test';

/** Assets & debts → Import from a spreadsheet. */
export class ImportPage {
  readonly heading: Locator;
  readonly templateLink: Locator;
  readonly columnHelp: Locator;
  readonly fileInput: Locator;
  readonly summary: Locator;
  readonly fileErrors: Locator;
  readonly ignoredColumns: Locator;
  readonly preview: Locator;
  readonly importButton: Locator;
  readonly problem: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1, name: 'Import from a spreadsheet' });
    this.templateLink = page.getByRole('link', { name: 'Download the template (CSV)' });
    this.columnHelp = page.getByText('What goes in each column');
    this.fileInput = page.getByLabel('Spreadsheet file (CSV)');
    this.summary = page.getByTestId('import-summary');
    this.fileErrors = page.getByTestId('import-file-errors');
    this.ignoredColumns = page.getByTestId('import-ignored');
    this.preview = page.getByRole('table', { name: 'Rows to import' });
    this.importButton = page.getByRole('button', { name: /^Import \d+ items?$/ });
    this.problem = page.locator('.import-result').getByRole('alert');
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/assets/import');
    await expect(this.heading).toBeVisible();
  }

  /** Choose a CSV file, as if picked from the computer. The preview appears once the server has checked it. */
  async choose(csv: string, name = 'my-assets.csv'): Promise<void> {
    await this.fileInput.setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await expect(this.summary).toBeVisible();
  }

  /** The preview row for an item, by the name in the file. */
  row(name: string): Locator {
    return this.preview.locator('tbody tr').filter({ has: this.page.getByRole('rowheader', { name, exact: true }) });
  }
}
