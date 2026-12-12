import { expect, type Locator, type Page } from '@playwright/test';

/** Settings → Profile: rename the profile, or delete it and its vault. */
export class ProfileSettingsPage {
  readonly panel: Locator;
  readonly name: Locator;
  readonly renameButton: Locator;
  readonly renameError: Locator;
  readonly deleteSection: Locator;
  readonly startDelete: Locator;
  readonly warning: Locator;
  readonly confirmName: Locator;
  readonly passphrase: Locator;
  readonly deleteButton: Locator;
  readonly cancelDelete: Locator;
  readonly deleteSummary: Locator;

  constructor(readonly page: Page) {
    this.panel = page.getByTestId('profile-settings');
    this.name = this.panel.getByLabel('Profile name');
    this.renameButton = this.panel.getByRole('button', { name: 'Rename profile' });
    this.renameError = page.locator('#rename-profile-name-error');
    this.deleteSection = this.panel.getByRole('region', { name: 'Delete this profile' });
    this.startDelete = this.deleteSection.getByRole('button', { name: 'Delete this profile…' });
    this.warning = this.deleteSection.getByRole('note');
    this.confirmName = this.deleteSection.getByLabel(/^Type .+ to confirm$/);
    this.passphrase = this.deleteSection.getByLabel('Your passphrase');
    this.deleteButton = this.deleteSection.getByRole('button', { name: 'Delete profile and vault for good' });
    this.cancelDelete = this.deleteSection.getByRole('button', { name: 'Cancel' });
    this.deleteSummary = page.locator('#delete-profile-summary');
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/settings');
    await expect(this.name).toBeVisible();
  }

  fieldError(field: 'confirmName' | 'ownerPassphrase'): Locator {
    return this.page.locator(`#delete-profile-${field}-error`);
  }

  async rename(name: string): Promise<void> {
    await this.name.fill(name);
    await this.renameButton.click();
  }

  async deleteProfile(confirmName: string, passphrase: string): Promise<void> {
    if (await this.startDelete.isVisible()) await this.startDelete.click();
    await this.confirmName.fill(confirmName);
    await this.passphrase.fill(passphrase);
    await this.deleteButton.click();
  }
}
