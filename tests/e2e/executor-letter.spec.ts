import { test, expect } from '../fixtures';
import { NO_SESSION } from '../support/constants';

/**
 * Settings → Family passphrases → "Print a letter for your executor": a letter to keep with the
 * will. It says where the vault is, how to open it and who has a family passphrase, and never holds
 * a passphrase.
 */

test.use({ storageState: NO_SESSION });

const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };

test('the owner prints a letter naming each family member, with no passphrase in it @smoke', async ({ page, freshProfile, familySettings }) => {
  await freshProfile.signIn('owner');
  await familySettings.goto();
  await familySettings.add(maria.name, maria.passphrase);
  await expect(familySettings.names()).toHaveText(['Family', 'Maria']);

  await page.getByTestId('executor-letter-link').click();
  await expect(page).toHaveURL(/#\/settings\/letter$/);
  const letter = page.getByTestId('executor-letter');
  await expect(letter.getByRole('heading', { name: 'Letter to my executor', level: 1 })).toBeVisible();
  await expect(letter.getByTestId('letter-people').locator('tbody tr td:first-child')).toHaveText(['Family', 'Maria']);
  await expect(letter.getByTestId('letter-where')).toContainText(`as the profile “${freshProfile.name}”`);
  await expect(letter.getByTestId('letter-how')).toContainText('https://ameriscottesting.github.io/heirfolder/');
  await expect(letter).toContainText('It does not contain any passphrase.');
  await expect(letter.getByRole('button', { name: 'Print this letter' })).toBeVisible();
  await expect(page).toHaveTitle('Letter to my executor · HeirFolder');

  const text = await page.locator('body').innerText();
  for (const secret of [freshProfile.ownerPassphrase, freshProfile.familyPassphrase, maria.passphrase]) {
    expect(text, 'no passphrase in the letter').not.toContain(secret);
  }
  expect(await page.content(), 'nor in the page source').not.toContain(maria.passphrase);
});

test('printing leaves out the buttons and keeps the letter', async ({ page, freshProfile }) => {
  await freshProfile.signIn('owner');
  await page.goto('/#/settings/letter');
  await expect(page.getByTestId('letter-people')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('button', { name: 'Print this letter' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Letter to my executor', level: 2 })).toBeVisible();
});

test('family members can\'t open the letter', async ({ page, freshProfile }) => {
  await freshProfile.signIn('family');
  await page.goto('/#/settings/letter');
  await expect(page.getByText('Only the owner can make changes.')).toBeVisible();
  await expect(page.getByTestId('executor-letter')).toHaveCount(0);
});
