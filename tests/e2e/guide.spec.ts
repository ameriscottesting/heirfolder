import { test, expect } from '../fixtures';
import { STORAGE_STATE } from '../support/constants';
import { uid } from '../data/factories';

test('a step the owner adds appears for family straight away', async ({ browser, page, guide, ownerApi }) => {
  const title = `Cancel the phone contract ${uid()}`;

  // Owner adds a step as number 2, with a contact.
  await guide.goto();
  await guide.addStep.click();
  await page.getByLabel('Step', { exact: true }).fill(title);
  await page.getByLabel('Details').fill('Ask for the final bill.');
  await page.getByLabel('Position in the list').fill('2');
  await page.getByLabel('Contact').selectOption({ label: 'Dana Whitfield' });
  await page.getByRole('button', { name: 'Add step' }).click();
  await expect(page.getByRole('status')).toHaveText('Step added.');

  const step = (await ownerApi.vault()).guideSteps.find((s) => s.title === title)!;
  ownerApi.track('/api/guide-steps', step.id);

  // Family, in a separate browser context, sees it in the right place.
  const familyContext = await browser.newContext({ storageState: STORAGE_STATE.family });
  const familyPage = await familyContext.newPage();
  await familyPage.goto('/#/guide');
  const steps = familyPage.getByRole('list', { name: 'First steps' }).getByRole('listitem');
  await expect(steps.filter({ hasText: title })).toContainText('Dana Whitfield');
  const titles = await steps.getByRole('heading', { level: 3 }).allTextContents();
  expect(titles.indexOf(title)).toBeGreaterThan(titles.indexOf('Get certified copies of the death certificate'));
  await familyContext.close();
});
