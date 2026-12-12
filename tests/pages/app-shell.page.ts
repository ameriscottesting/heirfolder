import type { Locator, Page } from '@playwright/test';

/** The parts of the app that are on every signed-in page. */
export class AppShell {
  readonly nav: Locator;
  readonly roleBadge: Locator;
  /** The name of the profile that's open, next to the role badge. */
  readonly profileName: Locator;
  readonly lockButton: Locator;
  readonly flash: Locator;
  readonly heading: Locator;

  constructor(readonly page: Page) {
    this.nav = page.getByRole('navigation', { name: 'Main' });
    this.roleBadge = page.getByTestId('role-badge');
    this.profileName = page.getByTestId('profile-name');
    this.lockButton = page.getByRole('button', { name: 'Lock' });
    this.flash = page.getByRole('status').filter({ hasText: /./ }).first();
    this.heading = page.getByRole('heading', { level: 1 });
  }

  navLink(name: string): Locator {
    return this.nav.getByRole('link', { name, exact: true });
  }

  async navigateTo(name: string): Promise<void> {
    await this.navLink(name).click();
  }
}
