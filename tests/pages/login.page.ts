import { expect, type Locator, type Page } from '@playwright/test';

export class LoginPage {
  readonly passphrase: Locator;
  readonly unlockButton: Locator;
  readonly errorSummary: Locator;
  readonly fieldError: Locator;

  constructor(readonly page: Page) {
    this.passphrase = page.getByLabel('Passphrase');
    this.unlockButton = page.getByRole('button', { name: 'Unlock' });
    this.errorSummary = page.locator('#login-summary');
    this.fieldError = page.locator('#login-passphrase-error');
  }

  async goto(): Promise<void> {
    await this.page.goto('/');
    await expect(this.passphrase).toBeVisible();
  }

  async unlock(passphrase: string): Promise<void> {
    await this.passphrase.fill(passphrase);
    await this.unlockButton.click();
  }
}
