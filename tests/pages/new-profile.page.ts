import type { Locator, Page } from '@playwright/test';

/** "Add a profile" (or "Create your profile" when there are none yet) on the launch screen. */
export class NewProfilePage {
  readonly heading: Locator;
  readonly name: Locator;
  readonly ownerPassphrase: Locator;
  readonly familyPassphrase: Locator;
  readonly createButton: Locator;
  readonly cancelButton: Locator;
  readonly errorSummary: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { level: 2, name: /Add a profile|Create your profile/ });
    this.name = page.getByLabel('Name', { exact: true });
    this.ownerPassphrase = page.getByLabel('Your passphrase');
    this.familyPassphrase = page.getByLabel('Family passphrase');
    this.createButton = page.getByRole('button', { name: 'Create profile' });
    this.cancelButton = page.getByRole('button', { name: 'Cancel' });
    this.errorSummary = page.locator('#new-profile-summary');
  }

  fieldError(field: 'name' | 'ownerPassphrase' | 'familyPassphrase'): Locator {
    return this.page.locator(`#new-profile-${field}-error`);
  }

  async create(input: { name: string; ownerPassphrase: string; familyPassphrase: string }): Promise<void> {
    await this.name.fill(input.name);
    await this.ownerPassphrase.fill(input.ownerPassphrase);
    await this.familyPassphrase.fill(input.familyPassphrase);
    await this.createButton.click();
  }
}
