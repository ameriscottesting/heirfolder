import { test, expect } from '../fixtures';
import { buildAsset, buildContact } from '../data/factories';
import { emptyState, InfoTip } from '../pages';
import { NO_SESSION, STORAGE_STATE } from '../support/constants';

/**
 * Help for first-time users: the getting-started checklist, empty states and info icons.
 * Most of these need an empty vault, so they use a fresh profile per test (the demo one is full).
 */

const STEPS = [
  'Add your first asset or debt',
  'Tell your family how to claim something',
  'Add someone your family should call',
  'Note where an important paper is kept',
  'Write the first step of the family guide',
];

test.describe('Getting started checklist', () => {
  test.use({ storageState: NO_SESSION });

  test('a new profile starts with every step to do, each linking to where you do it @smoke', async ({ freshProfile, checklist, overview, page }) => {
    await freshProfile.signIn('owner');
    await overview.goto();
    await expect(checklist.steps).toHaveText(STEPS.map((s) => new RegExp(`^${s}`)));
    await expect(checklist.progressText).toHaveText('0 of 5 done');
    await expect(checklist.progressBar).toHaveAttribute('value', '0');

    await checklist.stepLink('Note where an important paper is kept').click();
    await expect(page).toHaveURL(/#\/documents\/new$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add a document');
  });

  test('steps tick themselves off, however the thing was added', async ({ freshProfile, checklist, overview, page }) => {
    await freshProfile.signIn('owner');
    // Added through the API, not through the checklist's links.
    await page.request.post('/api/assets', { data: buildAsset({ howToClaim: 'Call the bank on 0800 000 000.' }) });
    await page.request.post('/api/contacts', { data: buildContact() });
    await overview.goto();

    await expect(checklist.progressText).toHaveText('3 of 5 done');
    await expect(checklist.progressBar).toHaveAttribute('value', '3');
    for (const done of [STEPS[0], STEPS[1], STEPS[2]]) {
      await expect(checklist.step(done)).toContainText('(done)');
      await expect(checklist.stepLink(done)).toHaveCount(0);
    }
    await expect(checklist.stepLink(STEPS[3])).toBeVisible();
  });

  test('"how to claim" links to the first item that still needs instructions', async ({ freshProfile, checklist, overview, page }) => {
    await freshProfile.signIn('owner');
    const res = await page.request.post('/api/assets', { data: buildAsset({ howToClaim: '' }) });
    const { id, name } = (await res.json()) as { id: string; name: string };
    await overview.goto();
    await expect(checklist.step(STEPS[0])).toContainText('(done)');

    await checklist.stepLink(STEPS[1]).click();
    await expect(page).toHaveURL(new RegExp(`#/assets/${id}/edit$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Edit ${name}`);
  });

  test('hiding it is remembered, and Settings can bring it back', async ({ freshProfile, checklist, overview, page }) => {
    await freshProfile.signIn('owner');
    await overview.goto();
    await checklist.hideButton.click();
    await expect(checklist.region).toBeHidden();

    await page.reload();
    await expect(overview.netWorth).toBeVisible();
    await expect(checklist.region).toBeHidden();

    await page.goto('/#/settings');
    await page.getByTestId('checklist-hidden').getByRole('button', { name: 'Show it on the overview again' }).click();
    await expect(page).toHaveURL(/#\/overview$/);
    await expect(checklist.region).toBeVisible();
  });

  test('family never sees it', async ({ freshProfile, checklist, overview }) => {
    await freshProfile.signIn('family');
    await overview.goto();
    await expect(overview.netWorth).toBeVisible();
    await expect(checklist.region).toHaveCount(0);
  });
});

test.describe('Getting started, once everything is done', () => {
  test.use({ storageState: STORAGE_STATE.owner });

  test('the demo profile has done every step, so the checklist is gone', async ({ overview, checklist, page }) => {
    await overview.goto();
    await expect(checklist.region).toHaveCount(0);
    await page.goto('/#/settings');
    await expect(page.getByLabel('GBP per 1 USD')).toBeVisible();
    await expect(page.getByTestId('checklist-hidden')).toHaveCount(0);
  });
});

test.describe('Empty states', () => {
  test.use({ storageState: NO_SESSION });

  const PAGES = [
    { path: '#/assets', testId: 'assets-empty', title: 'No assets or debts yet', add: 'Add your first item', addUrl: /#\/assets\/new$/, importUrl: /#\/assets\/import$/ },
    { path: '#/contacts', testId: 'contacts-empty', title: 'No contacts yet', add: 'Add your first contact', addUrl: /#\/contacts\/new$/, importUrl: /#\/contacts\/import$/ },
    { path: '#/documents', testId: 'documents-empty', title: 'No documents yet', add: 'Add your first document', addUrl: /#\/documents\/new$/, importUrl: /#\/documents\/import$/ },
  ];

  for (const p of PAGES) {
    test(`${p.path}: the owner is told what goes here and how to add or import it`, async ({ freshProfile, page }) => {
      await freshProfile.signIn('owner');
      await page.goto(`/${p.path}`);
      const empty = emptyState(page, p.testId);
      await expect(empty).toContainText(p.title);
      await empty.getByRole('link', { name: 'Import from spreadsheet' }).click();
      await expect(page).toHaveURL(p.importUrl);
      await page.goBack();
      await emptyState(page, p.testId).getByRole('link', { name: p.add }).click();
      await expect(page).toHaveURL(p.addUrl);
    });
  }

  test('an empty family guide says what will appear, and offers the first step', async ({ freshProfile, guide, page }) => {
    await freshProfile.signIn('owner');
    await guide.goto();
    await expect(emptyState(page, 'steps-empty')).toContainText('No steps written yet');
    await expect(emptyState(page, 'guide-items-empty')).toContainText('No accounts or property listed yet');
    await emptyState(page, 'steps-empty').getByRole('link', { name: 'Write the first step' }).click();
    await expect(page).toHaveURL(/#\/guide\/new$/);
  });

  test('the overview explains the empty "By type" panel', async ({ freshProfile, overview, page }) => {
    await freshProfile.signIn('owner');
    await overview.goto();
    await expect(emptyState(page, 'by-type-empty')).toContainText('Add your bank accounts, pensions, property and debts');
  });

  test('family gets an explanation, and nothing to click that would change anything', async ({ freshProfile, page, shell }) => {
    await freshProfile.signIn('family');
    for (const [path, testId] of [['#/assets', 'assets-empty'], ['#/contacts', 'contacts-empty'], ['#/documents', 'documents-empty'], ['#/guide', 'steps-empty']]) {
      await page.goto(`/${path}`);
      const empty = emptyState(page, testId);
      await expect(empty, path).toBeVisible();
      await expect(empty.getByRole('link'), path).toHaveCount(0);
    }
    await expect(emptyState(page, 'steps-empty')).toContainText('contact the people listed under Contacts');
    await expect(shell.roleBadge).toHaveText('Family · read only');
  });
});

test.describe('Info icons', () => {
  test.use({ storageState: STORAGE_STATE.owner });

  test('every total on the overview explains itself @smoke', async ({ overview }) => {
    await overview.goto();
    for (const total of [overview.netWorth, overview.totalAssets, overview.totalLiabilities, overview.payoutsOnDeath]) {
      const tip = new InfoTip(total);
      await expect(tip.button).toBeVisible();
      // Screen readers get the explanation as the button's description, without opening it.
      await expect(tip.button).toHaveAccessibleDescription(/\w{3,}/);
    }
    await expect(new InfoTip(overview.payoutsOnDeath).button).toHaveAccessibleDescription(/kept out of net worth/);
  });

  test('hover shows the explanation, and moving away hides it', async ({ overview, page }) => {
    await overview.goto();
    const tip = new InfoTip(overview.netWorth);
    await expect(tip.bubble).toBeHidden();
    await tip.button.hover();
    await expect(tip.bubble).toBeVisible();
    await expect(tip.bubble).toContainText('Life insurance is not included');
    await page.mouse.move(0, 0);
    await expect(tip.bubble).toBeHidden();
  });

  test('tapping toggles it, and Escape closes it', async ({ overview }) => {
    await overview.goto();
    const tip = new InfoTip(overview.totalLiabilities);
    await tip.button.click();
    await expect(tip.button).toHaveAttribute('aria-expanded', 'true');
    await expect(tip.bubble).toBeVisible();
    await tip.button.press('Escape');
    await expect(tip.button).toHaveAttribute('aria-expanded', 'false');
    await expect(tip.bubble).toBeHidden();
  });

  test('form fields explain the tricky ones, reachable from the keyboard', async ({ page }) => {
    await page.goto('/#/assets/new');
    const reference = InfoTip.forField(page, 'reference');
    await expect(reference.button).toHaveAccessibleDescription(/A full number would be a risk/);
    // The info icon sits just before the field: Shift+Tab from the field lands on it and shows the explanation.
    await page.getByLabel('Reference').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(reference.button).toBeFocused();
    await expect(reference.bubble).toBeVisible();
    // The field's own label is unchanged, so getByLabel still finds exactly one control.
    await expect(page.getByLabel('Reference')).toHaveCount(1);
  });

  test('a "Review" tag says why the item is flagged', async ({ assetList }) => {
    await assetList.goto();
    // The demo pension was last reviewed in March 2025.
    const row = assetList.row('Workplace pension');
    await expect(row.getByText('Review', { exact: true })).toHaveAttribute('title', 'Not reviewed in over 180 days');
  });
});
