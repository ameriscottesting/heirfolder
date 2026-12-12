import type { Locator, Page } from '@playwright/test';

export class GuidePage {
  readonly heading: Locator;
  readonly steps: Locator;
  readonly printButton: Locator;
  readonly addStep: Locator;

  constructor(readonly page: Page) {
    this.heading = page.getByRole('heading', { name: 'Family guide' });
    this.steps = page.getByRole('list', { name: 'First steps' }).getByRole('listitem');
    this.printButton = page.getByRole('button', { name: 'Print this guide' });
    this.addStep = page.getByRole('link', { name: 'Add step' });
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/guide');
    await this.heading.waitFor();
  }

  countrySection(countryName: string): Locator {
    return this.page.locator('.guide-country').filter({ has: this.page.getByRole('heading', { level: 2, name: countryName }) });
  }

  stepTitles(): Promise<string[]> {
    return this.steps.getByRole('heading', { level: 3 }).allTextContents();
  }
}
