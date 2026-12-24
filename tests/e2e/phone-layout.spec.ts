import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { SEED } from '../data/factories';
import { NO_SESSION, STORAGE_STATE } from '../support/constants';

/**
 * Every screen fits a phone: nothing is wider than the screen, so nothing needs scrolling
 * sideways. On a phone, data tables turn into one card per row, each value labelled with its
 * column name. Runs in Chromium, Firefox and WebKit at 320, 360 and 412 px (320 is what the Android emulator reports).
 */

const OWNER_PAGES = [
  '#/overview', '#/assets', `#/assets/${SEED.ukFlat}`, `#/assets/${SEED.ukFlat}/edit`, '#/assets/new', '#/assets/import',
  '#/contacts', '#/contacts/new', '#/documents', '#/documents/new', '#/guide', '#/guide/new', '#/settings',
  '#/contacts/import', '#/documents/import', '#/guide/import', '#/settings/letter',
];
const FAMILY_PAGES = ['#/guide', '#/overview', '#/assets', `#/assets/${SEED.ukFlat}`, '#/contacts', '#/documents'];

/** Elements that stick out past the right edge of the screen (outside a box that scrolls on its own). */
async function overflow(page: Page): Promise<{ page: number; screen: number; sticking: string[] }> {
  return page.evaluate(() => {
    const screen = document.documentElement.clientWidth;
    const scrollsItself = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX)) return true;
      }
      return false;
    };
    const sticking = Array.from(document.querySelectorAll('#app *'))
      // A list box's options are drawn inside the box (Firefox still reports their full width).
      .filter((el) => el.tagName !== 'OPTION' && el.getBoundingClientRect().right > screen + 1 && !scrollsItself(el))
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ').join('.')}` : ''}: ${el.textContent?.trim().slice(0, 40)}`);
    return { page: document.documentElement.scrollWidth, screen, sticking };
  });
}

async function expectFits(page: Page, hash: string): Promise<void> {
  await page.goto(`/${hash}`);
  await expect(page.locator('main h1')).toBeVisible();
  await expectNothingWider(page, hash);
}

async function expectNothingWider(page: Page, hash: string): Promise<void> {
  const result = await overflow(page);
  expect(result.sticking, `${hash}: wider than a ${result.screen}px screen`).toEqual([]);
  expect(result.page, `${hash}: scrolls sideways`).toBeLessThanOrEqual(result.screen);
}

for (const width of [320, 360, 412]) {
  test.describe(`On a ${width}px wide phone`, () => {
    test.use({ viewport: { width, height: 800 } });

    test.describe('as the owner', () => {
      test.use({ storageState: STORAGE_STATE.owner });
      for (const hash of OWNER_PAGES) {
        test(`${hash} fits the screen`, async ({ page }) => {
          await expectFits(page, hash);
        });
      }
    });

    test.describe('as family', () => {
      test.use({ storageState: STORAGE_STATE.family });
      for (const hash of FAMILY_PAGES) {
        test(`${hash} fits the screen`, async ({ page }) => {
          await expectFits(page, hash);
        });
      }
    });

    test.describe('before signing in', () => {
      test.use({ storageState: NO_SESSION });
      test('the launch screens fit the screen', async ({ page, loginPage }) => {
        await loginPage.open();
        await expectNothingWider(page, 'profile tiles');
        await loginPage.chooseProfile('Demo');
        await expectNothingWider(page, 'passphrase');
        await loginPage.chooseAnotherProfile.click();
        for (const [button, heading] of [['Add a profile', 'Add a profile'], ['Open a vault file', 'Open a vault file']]) {
          await page.getByRole('button', { name: button, exact: true }).click();
          await expect(page.getByRole('heading', { name: heading })).toBeVisible();
          await expectNothingWider(page, heading);
          await page.getByRole('button', { name: 'Cancel' }).click();
        }
      });
    });
  });
}

test.describe('Tables on a phone', () => {
  test.use({ viewport: { width: 360, height: 800 }, storageState: STORAGE_STATE.owner });

  test('each asset is a card, with every value labelled', async ({ page }) => {
    await page.goto('/#/assets');
    const table = page.getByRole('table', { name: 'Assets and debts' });
    // Still a real table for screen readers; the column headings are only hidden from view.
    await expect(table.getByRole('columnheader', { name: 'Institution' })).toBeAttached();
    const headings = await table.locator('thead').boundingBox();
    expect(headings!.height).toBeLessThanOrEqual(1);
    const flat = table.getByRole('row').filter({ has: page.getByRole('link', { name: 'Manchester flat', exact: true }) });
    const labels = await flat.locator('td').evaluateAll((cells) =>
      cells.map((c) => `${getComputedStyle(c, '::before').content.replace(/"/g, '')}: ${c.textContent}`));
    expect(labels).toEqual([
      'Type: Property', 'Country: 🇬🇧 United Kingdom', 'Institution: HM Land Registry', 'Value: £240,000.00', 'Your share (USD): $303,797.47',
    ]);
  });

  test('the overview\'s totals by country are labelled cards too', async ({ page }) => {
    await page.goto('/#/overview');
    const us = page.getByRole('table', { name: 'Totals by country' }).getByRole('row').filter({ hasText: 'United States' });
    await expect(us.locator('td').first()).toHaveAttribute('data-label', 'Assets');
    const box = await us.boundingBox();
    expect(box!.height).toBeGreaterThan(60); // stacked, not one line
  });

  test('on a computer the same table keeps its columns', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/#/assets');
    await expect(page.getByRole('table', { name: 'Assets and debts' }).locator('thead')).toBeInViewport();
  });
});
