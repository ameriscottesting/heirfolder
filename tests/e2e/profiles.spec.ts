import { request } from '@playwright/test';
import { test, expect } from '../fixtures';
import { buildProfile } from '../data/factories';
import { BASE_URL, DEMO_PROFILE, NO_SESSION, PASSPHRASES } from '../support/constants';

/**
 * The launch screen: a tile per profile, then that profile's passphrase.
 * Profiles can't be deleted (that would delete a vault), so every test uses a unique name.
 */

// These tests start signed out.
test.use({ storageState: { cookies: [], origins: [] } });

/** Create a profile through the API: much faster than the form, for tests that aren't about the form. */
async function seedProfile() {
  const input = buildProfile();
  const api = await request.newContext({ baseURL: BASE_URL, storageState: NO_SESSION });
  const res = await api.post('/api/profiles', { data: input });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await api.dispose();
  return { ...input, id };
}

test.describe('Choosing a profile', () => {
  test('the launch screen shows a tile per profile @smoke', async ({ loginPage, page }) => {
    const profile = await seedProfile();
    await loginPage.open();
    await expect(page).toHaveTitle('Choose a profile · Kinfolio');
    await expect(loginPage.tiles.first()).toHaveText(`D${DEMO_PROFILE.name}`); // initials badge + name
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeVisible();
    await expect(loginPage.tile(profile.name)).toBeVisible();
  });

  test('a tile asks for that profile’s passphrase, and you can go back', async ({ loginPage, page }) => {
    await loginPage.open();
    await loginPage.chooseProfile(DEMO_PROFILE.name);
    await expect(loginPage.unlockHeading).toHaveText('Unlock Demo');
    await expect(page).toHaveTitle('Unlock Demo · Kinfolio');
    await expect(loginPage.passphrase).toBeFocused();

    await loginPage.chooseAnotherProfile.click();
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeFocused();
  });

  test('the tiles work from the keyboard', async ({ loginPage, shell }) => {
    await loginPage.open();
    await expect(loginPage.tiles.first()).toBeFocused();
    await loginPage.page.keyboard.press('Enter');
    await expect(loginPage.passphrase).toBeFocused();
    await loginPage.page.keyboard.type(PASSPHRASES.family);
    await loginPage.page.keyboard.press('Enter');
    await expect(shell.roleBadge).toHaveText('Family · read only');
  });

  test('each profile opens its own vault, with the role its passphrase gives', async ({ loginPage, shell, overview, page }) => {
    const profile = await seedProfile();
    await loginPage.goto(profile.name);
    await loginPage.unlock(profile.ownerPassphrase);
    await expect(shell.roleBadge).toHaveText('Owner');
    await expect(shell.profileName).toHaveText(profile.name);
    await expect(overview.netWorth).toContainText('$0.00');
    await expect(page.getByText('Manchester flat')).toHaveCount(0);

    await shell.lockButton.click();
    await loginPage.chooseProfile(profile.name);
    await loginPage.unlock(profile.familyPassphrase);
    await expect(shell.roleBadge).toHaveText('Family · read only');
    await expect(shell.profileName).toHaveText(profile.name);
  });

  test("another profile's passphrase is refused", async ({ loginPage, page }) => {
    const profile = await seedProfile();
    await loginPage.goto(profile.name);
    await loginPage.unlock(PASSPHRASES.owner);
    await expect(loginPage.errorSummary).toHaveText('That passphrase is not correct');
    await expect(loginPage.passphrase).toHaveAttribute('aria-invalid', 'true');
    await expect(page).not.toHaveURL(/overview|guide/);
  });
});

test.describe('Adding a profile', () => {
  test('a new profile opens straight away and gets its own tile @smoke', async ({ loginPage, newProfile, shell, page }) => {
    const profile = buildProfile();
    await loginPage.open();
    await loginPage.addProfileButton.click();
    await expect(newProfile.heading).toHaveText('Add a profile');
    await expect(newProfile.ownerPassphrase).toHaveAttribute('type', 'password');
    await expect(newProfile.familyPassphrase).toHaveAttribute('type', 'password');
    await newProfile.create(profile);

    await expect(shell.roleBadge).toHaveText('Owner');
    await expect(shell.profileName).toHaveText(profile.name);
    await expect(page).toHaveURL(/#\/overview$/);

    await shell.lockButton.click();
    await expect(loginPage.tile(profile.name)).toBeVisible();
  });

  test('mistakes are shown on the fields before anything is created', async ({ loginPage, newProfile, page }) => {
    await loginPage.open();
    await loginPage.addProfileButton.click();
    await newProfile.create({ name: 'demo', ownerPassphrase: 'too-short', familyPassphrase: 'too-short' });

    await expect(newProfile.errorSummary).toHaveText('Some fields need attention');
    await expect(newProfile.fieldError('name')).toHaveText('There is already a profile with this name');
    await expect(newProfile.fieldError('ownerPassphrase')).toHaveText('Use at least 12 characters');
    await expect(newProfile.fieldError('familyPassphrase')).toHaveText('Use at least 12 characters');
    await expect(newProfile.name).toBeFocused();

    await newProfile.create({ name: `Twin ${Date.now()}`, ownerPassphrase: 'same-passphrase-x', familyPassphrase: 'same-passphrase-x' });
    await expect(newProfile.fieldError('familyPassphrase')).toHaveText('Must be different from your own passphrase');
    await expect(page).not.toHaveURL(/overview/);
  });

  test('the server has the final say on duplicate names', async ({ loginPage, newProfile }) => {
    // Someone else adds the same name after this page loaded its list of profiles.
    await loginPage.open();
    await loginPage.addProfileButton.click();
    const taken = await seedProfile();
    await newProfile.create(buildProfile({ name: taken.name }));
    await expect(newProfile.fieldError('name')).toHaveText('There is already a profile with this name');
  });

  test('cancel goes back to the tiles', async ({ loginPage, newProfile }) => {
    await loginPage.open();
    await loginPage.addProfileButton.click();
    await newProfile.cancelButton.click();
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeVisible();
  });
});

test.describe('First run', () => {
  test('with no profiles yet, the launch screen asks you to create one', async ({ page, newProfile }) => {
    // The test server always has the demo profile, so pretend the list is empty.
    await page.route('**/api/profiles', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue(),
    );
    await page.goto('/');
    await expect(newProfile.heading).toHaveText('Create your profile');
    await expect(page).toHaveTitle('Create your profile · Kinfolio');
    await expect(newProfile.cancelButton).toHaveCount(0);
    await expect(newProfile.name).toBeFocused();
  });
});
