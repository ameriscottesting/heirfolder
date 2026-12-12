import { test, expect } from '../fixtures';
import { SEED } from '../data/factories';
import { STORAGE_STATE } from '../support/constants';

// Everything here runs as the next of kin.
test.use({ storageState: STORAGE_STATE.family });

test.describe('What family sees', () => {
  test('the guide puts first steps first, in order @smoke', async ({ guide }) => {
    await guide.goto();
    expect((await guide.stepTitles()).slice(0, 3)).toEqual([
      'Get certified copies of the death certificate',
      'Call the UK solicitor',
      'Call the Colombian notary',
    ]);
    await expect(guide.steps.nth(1)).toContainText('+44 20 7946 0000');
  });

  test('every country section explains how to claim each item', async ({ guide }) => {
    await guide.goto();
    const colombia = guide.countrySection('🇨🇴 Colombia');
    await expect(colombia.getByRole('article', { name: 'Medellín apartment' })).toContainText('apostille');
    await expect(colombia).toContainText('COP 650,000,000');
    await expect(guide.countrySection('🇬🇧 United Kingdom').getByRole('article', { name: 'Manchester flat', exact: true }))
      .toContainText('Priya Shah (+44 20 7946 0000)');
  });

  test('phone numbers and emails are tappable links', async ({ guide, page }) => {
    await guide.goto();
    await expect(page.getByRole('link', { name: '+57 604 000 0000' }).first()).toHaveAttribute('href', 'tel:+576040000000');
    await expect(page.getByRole('link', { name: 'priya@example.co.uk' }).first()).toHaveAttribute('href', 'mailto:priya@example.co.uk');
  });

  test('there are no editing controls anywhere', async ({ page, shell, guide }) => {
    await guide.goto();
    await expect(shell.navLink('Settings')).toHaveCount(0);
    for (const path of ['#/guide', '#/assets', `#/assets/${SEED.ukFlat}`, '#/contacts', '#/documents']) {
      await page.goto(`/${path}`);
      await expect(shell.heading).toBeVisible();
      await expect(page.getByRole('link', { name: /^(Add|Edit)/ }), path).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Delete/ }), path).toHaveCount(0);
    }
  });

  test('typing an edit address directly is refused', async ({ page }) => {
    await page.goto(`/#/assets/${SEED.ukFlat}/edit`);
    await expect(page.getByText('Only the owner can make changes.')).toBeVisible();
    await expect(page.locator('form')).toHaveCount(0);
  });

  test('the guide prints cleanly, without navigation', async ({ guide, page, shell }) => {
    await guide.goto();
    await expect(guide.printButton).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(shell.nav).toBeHidden();
    await expect(guide.printButton).toBeHidden();
    await expect(guide.heading).toBeVisible();
  });
});
