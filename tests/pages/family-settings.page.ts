import { expect, type Locator, type Page } from '@playwright/test';

/** Settings → Family passphrases: one per person, added, renamed and removed by the owner. */
export class FamilySettingsPage {
  readonly panel: Locator;
  readonly items: Locator;
  readonly startAdd: Locator;
  readonly addName: Locator;
  readonly addPassphrase: Locator;
  readonly addRepeat: Locator;
  readonly addButton: Locator;

  constructor(readonly page: Page) {
    this.panel = page.getByTestId('family-settings');
    this.items = this.panel.getByTestId('family-passphrase');
    this.startAdd = this.panel.getByRole('button', { name: 'Add a family passphrase…' });
    const add = page.locator('#add-family');
    this.addName = add.getByLabel('Who is it for?');
    this.addPassphrase = add.getByLabel('Their passphrase');
    this.addRepeat = add.getByLabel('Type it again');
    this.addButton = add.getByRole('button', { name: 'Add family passphrase' });
  }

  async goto(): Promise<void> {
    await this.page.goto('/#/settings');
    await expect(this.items.first()).toBeVisible();
  }

  item(name: string): Locator {
    return this.items.filter({ has: this.page.locator('.family-name', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
  }

  names(): Locator {
    return this.items.locator('.family-name');
  }

  addError(field: 'name' | 'passphrase' | 'repeat'): Locator {
    return this.page.locator(`#add-family-${field}-error`);
  }

  async add(name: string, passphrase: string, repeat = passphrase): Promise<void> {
    if (await this.startAdd.isVisible()) await this.startAdd.click();
    await this.addName.fill(name);
    await this.addPassphrase.fill(passphrase);
    await this.addRepeat.fill(repeat);
    await this.addButton.click();
  }

  async rename(from: string, to: string): Promise<void> {
    const item = this.item(from);
    await item.getByRole('button', { name: 'Rename' }).click();
    await item.getByLabel('Who is it for?').fill(to);
    await item.getByRole('button', { name: 'Save name' }).click();
  }

  async remove(name: string): Promise<void> {
    const item = this.item(name);
    await item.getByRole('button', { name: 'Remove…' }).click();
    await item.getByRole('button', { name: `Remove ${name}` }).click();
  }
}
