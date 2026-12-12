import { expect, type Locator, type Page } from '@playwright/test';

/** Import from spreadsheet, from the Assets & debts, Contacts, Documents or Family guide page. */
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
  /** Shown when some rows are ready and some aren't: fix and choose again, or skip the bad ones. */
  readonly choice: Locator;
  readonly skipButton: Locator;
  /** After importing with rows skipped. */
  readonly done: Locator;
  readonly skippedPanel: Locator;
  readonly downloadSkipped: Locator;
  readonly orderGuide: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1, name: /^Import / });
    this.templateLink = page.getByRole('link', { name: 'Download the template (CSV)' });
    this.columnHelp = page.getByText('What goes in each column');
    this.fileInput = page.getByLabel('Spreadsheet file (CSV)');
    this.summary = page.getByTestId('import-summary');
    this.fileErrors = page.getByTestId('import-file-errors');
    this.ignoredColumns = page.getByTestId('import-ignored');
    this.preview = page.getByRole('table', { name: 'Rows to import' });
    this.importButton = page.getByRole('button', { name: /^Import \d+ (items?|contacts?|documents?|steps?)$/ });
    this.problem = page.locator('.import-result').getByRole('alert');
    this.choice = page.getByTestId('import-choice');
    this.skipButton = this.choice.getByRole('button', { name: /^Import the \d+ .+ ready, skip \d+ rows?$/ });
    this.done = page.getByTestId('import-done');
    this.skippedPanel = page.getByTestId('import-skipped');
    this.downloadSkipped = this.skippedPanel.getByRole('link', { name: 'Download the skipped rows (CSV)' });
    this.orderGuide = page.getByRole('navigation', { name: 'Importing everything? Go in this order' });
  }

  async goto(kind: 'assets' | 'contacts' | 'documents' | 'steps' = 'assets'): Promise<void> {
    await this.page.goto(kind === 'steps' ? '/#/guide/import' : `/#/${kind}/import`);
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
