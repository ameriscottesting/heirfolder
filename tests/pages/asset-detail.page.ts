import type { Locator, Page } from '@playwright/test';

export class AssetDetailPage {
  readonly heading: Locator;
  readonly editLink: Locator;
  readonly deleteButton: Locator;
  readonly confirmDelete: Locator;
  readonly cancelDelete: Locator;
  readonly deleteError: Locator;
  readonly howToClaim: Locator;
  readonly contacts: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 1 });
    this.editLink = page.getByRole('link', { name: 'Edit', exact: true });
    this.deleteButton = page.getByRole('button', { name: 'Delete this item' });
    this.confirmDelete = page.getByRole('button', { name: 'Yes, delete' });
    this.cancelDelete = page.getByRole('button', { name: 'Cancel' });
    this.deleteError = page.locator('.delete-control').getByRole('alert');
    this.howToClaim = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'How to claim' }) });
    this.contacts = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Who to contact' }) });
  }

  async goto(id: string): Promise<void> {
    await this.page.goto(`/#/assets/${id}`);
    await this.heading.waitFor();
  }

  /** The value shown next to a label in the details list, e.g. detail("Ownership"). */
  detail(label: string): Locator {
    return this.page.locator('.dl-row').filter({ has: this.page.locator('dt', { hasText: label }) }).locator('dd');
  }
}
