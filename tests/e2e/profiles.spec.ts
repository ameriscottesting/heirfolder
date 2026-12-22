import { test, expect } from '../fixtures';
import { buildProfile, uid } from '../data/factories';
import { LoginPage } from '../pages';
import { DEMO_PROFILE, NO_SESSION, PASSPHRASES } from '../support/constants';

/**
 * The launch screen: a tile per profile, then that profile's passphrase; and renaming or
 * deleting a profile from Settings. Every test uses its own profiles with unique names, made
 * through the API by the `tempProfiles` fixture, which deletes them again afterwards.
 */

// These tests start signed out.
test.use({ storageState: NO_SESSION });

test.describe('Choosing a profile', () => {
  test('the launch screen shows a tile per profile @smoke', async ({ loginPage, page, tempProfiles }) => {
    const profile = await tempProfiles.create();
    await loginPage.open();
    await expect(page).toHaveTitle('Choose a profile · HeirFolder');
    await expect(loginPage.tiles.first()).toHaveText(`D${DEMO_PROFILE.name}`); // initials badge + name
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeVisible();
    await expect(loginPage.tile(profile.name)).toBeVisible();
  });

  test('a tile asks for that profile’s passphrase, and you can go back', async ({ loginPage, page }) => {
    await loginPage.open();
    await loginPage.chooseProfile(DEMO_PROFILE.name);
    await expect(loginPage.unlockHeading).toHaveText('Unlock Demo');
    await expect(page).toHaveTitle('Unlock Demo · HeirFolder');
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

  test('each profile opens its own vault, with the role its passphrase gives', async ({ loginPage, shell, overview, page, tempProfiles }) => {
    const profile = await tempProfiles.create();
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

  test("another profile's passphrase is refused", async ({ loginPage, page, tempProfiles }) => {
    const profile = await tempProfiles.create();
    await loginPage.goto(profile.name);
    await loginPage.unlock(PASSPHRASES.owner);
    await expect(loginPage.errorSummary).toHaveText('That passphrase is not correct');
    await expect(loginPage.passphrase).toHaveAttribute('aria-invalid', 'true');
    await expect(page).not.toHaveURL(/overview|guide/);
  });
});

test.describe('Adding a profile', () => {
  test('a new profile opens straight away and gets its own tile @smoke', async ({ loginPage, newProfile, shell, page, tempProfiles }) => {
    const profile = buildProfile();
    await loginPage.open();
    await loginPage.addProfileButton.click();
    await expect(newProfile.heading).toHaveText('Add a profile');
    await expect(page.getByTestId('first-run-welcome')).toHaveCount(0);
    await expect(newProfile.ownerPassphrase).toHaveAttribute('type', 'password');
    await expect(newProfile.familyPassphrase).toHaveAttribute('type', 'password');
    await newProfile.create(profile);

    await expect(shell.roleBadge).toHaveText('Owner');
    await expect(shell.profileName).toHaveText(profile.name);
    await expect(page).toHaveURL(/#\/overview$/);
    const session = (await (await page.request.get('/api/session')).json()) as { profile: { id: string } };
    tempProfiles.track({ ...profile, id: session.profile.id });

    await shell.lockButton.click();
    await expect(loginPage.tile(profile.name)).toBeVisible();
  });

  test('a new profile can show totals in another currency', async ({ loginPage, newProfile, shell, page, tempProfiles }) => {
    const profile = buildProfile();
    await loginPage.open();
    await loginPage.addProfileButton.click();
    await expect(newProfile.currency).toHaveValue('USD'); // this browser is set to en-US
    await newProfile.create({ ...profile, currency: 'EUR' });
    await expect(shell.profileName).toHaveText(profile.name);
    const session = (await (await page.request.get('/api/session')).json()) as { profile: { id: string } };
    tempProfiles.track({ ...profile, id: session.profile.id });
    await expect(page.getByText('All values in EUR')).toBeVisible();
    await expect(page.getByTestId('net-worth')).toContainText('€0.00');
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

  test('the server has the final say on duplicate names', async ({ loginPage, newProfile, tempProfiles }) => {
    // Someone else adds the same name after this page loaded its list of profiles.
    await loginPage.open();
    await loginPage.addProfileButton.click();
    const taken = await tempProfiles.create();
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
    await expect(page).toHaveTitle('Create your profile · HeirFolder');
    await expect(page.getByTestId('first-run-welcome')).toContainText('Welcome to HeirFolder');
    await expect(newProfile.cancelButton).toHaveCount(0);
    await expect(newProfile.name).toBeFocused();
  });
});

test.describe('Renaming a profile', () => {
  test('the new name shows in the header and on the tile @smoke', async ({ freshProfile, profileSettings, shell, loginPage }) => {
    await freshProfile.signIn('owner');
    await profileSettings.goto();
    await expect(profileSettings.name).toHaveValue(freshProfile.name);
    const newName = `Renamed ${uid()}`;
    await profileSettings.rename(newName);
    await expect(shell.flash).toHaveText(`Profile renamed to ${newName}.`);
    await expect(shell.profileName).toHaveText(newName);

    await shell.lockButton.click();
    await expect(loginPage.tile(newName)).toBeVisible();
    await expect(loginPage.tile(freshProfile.name)).toHaveCount(0);
    // Same vault, same passphrase.
    await loginPage.chooseProfile(newName);
    await loginPage.unlock(freshProfile.ownerPassphrase);
    await expect(shell.profileName).toHaveText(newName);
  });

  test('a name in use or left blank is refused on the field', async ({ freshProfile, profileSettings }) => {
    await freshProfile.signIn('owner');
    await profileSettings.goto();
    await profileSettings.rename('demo');
    await expect(profileSettings.renameError).toHaveText('There is already a profile with this name');
    await profileSettings.rename('   ');
    await expect(profileSettings.renameError).toHaveText('Enter a name for the profile');
    await expect(profileSettings.name).toBeFocused();
  });
});

test.describe('Deleting a profile', () => {
  test('takes the name and the owner passphrase, then the tile is gone @smoke', async ({ freshProfile, profileSettings, loginPage, page }) => {
    await freshProfile.signIn('owner');
    await profileSettings.goto();
    // Nothing destructive is on screen until you ask for it.
    await expect(profileSettings.deleteButton).toBeHidden();
    await profileSettings.startDelete.click();
    await expect(profileSettings.warning).toContainText('This can’t be undone.');
    await expect(profileSettings.confirmName).toBeFocused();
    await expect(profileSettings.passphrase).toHaveAttribute('type', 'password');

    await profileSettings.deleteProfile(freshProfile.name, freshProfile.ownerPassphrase);
    await expect(page.getByRole('status')).toHaveText(`Deleted the profile ${freshProfile.name} and its vault.`);
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeVisible();
    await expect(loginPage.tile(freshProfile.name)).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  });

  test('the wrong name, the family passphrase or a wrong one deletes nothing', async ({ freshProfile, profileSettings, page }) => {
    await freshProfile.signIn('owner');
    await profileSettings.goto();
    await profileSettings.deleteProfile('Someone else', freshProfile.ownerPassphrase);
    await expect(profileSettings.fieldError('confirmName')).toHaveText(`Type ${freshProfile.name} to confirm`);

    await profileSettings.deleteProfile(freshProfile.name, freshProfile.familyPassphrase);
    await expect(profileSettings.fieldError('ownerPassphrase')).toHaveText('Only the owner passphrase can delete a profile');

    await profileSettings.deleteProfile(freshProfile.name, 'not-the-passphrase');
    await expect(profileSettings.fieldError('ownerPassphrase')).toHaveText('That passphrase is not correct');
    await expect(profileSettings.passphrase).toBeFocused();

    // Still signed in, still there.
    await page.reload();
    await expect(profileSettings.name).toHaveValue(freshProfile.name);
  });

  test('cancel puts the delete button away again', async ({ freshProfile, profileSettings }) => {
    await freshProfile.signIn('owner');
    await profileSettings.goto();
    await profileSettings.startDelete.click();
    await profileSettings.cancelDelete.click();
    await expect(profileSettings.confirmName).toBeHidden();
    await expect(profileSettings.startDelete).toBeFocused();
  });

  test('family signed in elsewhere is sent back to the launch screen', async ({ freshProfile, profileSettings, browser, loginPage }) => {
    const familyContext = await browser.newContext({ storageState: NO_SESSION });
    const familyPage = await familyContext.newPage();
    const familyLogin = new LoginPage(familyPage);
    await familyLogin.goto(freshProfile.name);
    await familyLogin.unlock(freshProfile.familyPassphrase);
    await expect(familyPage.getByTestId('role-badge')).toHaveText('Family · read only');

    await freshProfile.signIn('owner');
    await profileSettings.goto();
    await profileSettings.deleteProfile(freshProfile.name, freshProfile.ownerPassphrase);
    // Wait for the launch screen first: a tile count of 0 is also true while the delete is still running.
    await expect(loginPage.tile(DEMO_PROFILE.name)).toBeVisible();
    await expect(loginPage.tile(freshProfile.name)).toHaveCount(0);

    // Family's next click finds the session gone.
    await familyPage.getByRole('link', { name: 'Contacts' }).click();
    await expect(familyLogin.tile(DEMO_PROFILE.name)).toBeVisible();
    await expect(familyLogin.tile(freshProfile.name)).toHaveCount(0);
    await familyContext.close();
  });
});
