import { expect, type Locator, type Page } from '@playwright/test';
import { DEMO_PROFILE } from '../support/constants';

/** The launch screen: profile tiles, then the chosen profile's passphrase. */
export class LoginPage {
  readonly tileList: Locator;
  readonly tiles: Locator;
  readonly addProfileButton: Locator;
  readonly unlockHeading: Locator;
  readonly passphrase: Locator;
  readonly unlockButton: Locator;
  readonly chooseAnotherProfile: Locator;
  readonly errorSummary: Locator;
  readonly fieldError: Locator;

  constructor(readonly page: Page) {
    this.tileList = page.getByRole('list', { name: 'Whose HeirFolder are you opening?' });
    this.tiles = this.tileList.getByRole('button');
    this.addProfileButton = page.getByRole('button', { name: 'Add a profile' });
    this.unlockHeading = page.getByRole('heading', { level: 2, name: /^Unlock / });
    this.passphrase = page.getByLabel('Passphrase');
    this.unlockButton = page.getByRole('button', { name: 'Unlock' });
    this.chooseAnotherProfile = page.getByRole('button', { name: 'Choose another profile' });
    this.errorSummary = page.locator('#login-summary');
    this.fieldError = page.locator('#login-passphrase-error');
  }

  tile(name: string): Locator {
    // The initials badge is aria-hidden, so a tile's accessible name is just the profile name.
    return this.tileList.getByRole('button', { name, exact: true });
  }

  /** Open the launch screen and wait for the tiles. */
  async open(): Promise<void> {
    await this.page.goto('/');
    await expect(this.tiles.first()).toBeVisible();
  }

  async chooseProfile(name: string): Promise<void> {
    await this.tile(name).click();
    await expect(this.passphrase).toBeVisible();
  }

  /** Open the launch screen and pick a profile (the demo one unless told otherwise). */
  async goto(profile: string = DEMO_PROFILE.name): Promise<void> {
    await this.open();
    await this.chooseProfile(profile);
  }

  async unlock(passphrase: string): Promise<void> {
    await this.passphrase.fill(passphrase);
    await this.unlockButton.click();
  }
}

