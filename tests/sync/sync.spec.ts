import type { Page } from '@playwright/test';
import { buildAsset } from '../data/factories';
import { FamilySettingsPage, LoginPage } from '../pages';
import { FAKE_ACCOUNT } from '../support/fake-google-server';
import type { FakeGoogleControl } from '../support/fake-google-control';
import type { TempProfile } from '../support/temp-profiles';
import { expect, signIn, test } from './sync-fixtures';

/**
 * Google Drive sync in the browser: the whole round trip through Google's (fake) sign-in page and
 * back, turning sync on, an edit arriving from the phone, and settling a conflict.
 */

test.describe.configure({ mode: 'serial' });

async function openSettings(page: Page, profile: TempProfile): Promise<void> {
  await signIn(page.request, profile);
  await page.goto('/#/settings');
  await expect(page.getByTestId('drive-sync')).toBeVisible();
}

async function connectAndSync(page: Page, profile: TempProfile): Promise<void> {
  await openSettings(page, profile);
  await page.getByTestId('drive-sync').getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(page).toHaveURL(/localhost:4396\/#\/settings$/);
  await expect(page.getByTestId('sync-account')).toHaveText(`Connected as ${FAKE_ACCOUNT}.`);
  await page.getByRole('button', { name: 'Sync this profile' }).click();
  await expect(page.getByRole('status')).toHaveText(`${profile.name} is now synced with Google Drive.`);
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-state', 'synced');
}

// Each test starts disconnected (the owner fixture does that), so it's requested even when unused.
test('@smoke connect Google Drive and sync the profile from Settings', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  await expect(page.getByTestId('sync-last')).toContainText('Last synced');
  expect(await google.vaultFile(profile.id)).toBeTruthy();
});

test('an edit made on the phone shows after Sync now', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => d.assets.push({ ...buildAsset({ name: 'Bought on the phone' }), id: 'phone-1' }));
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByRole('status')).toHaveText('Synced with Google Drive.');
  await page.goto('/#/assets');
  await expect(page.getByRole('link', { name: 'Bought on the phone' })).toBeVisible();
});

test('a conflict offers three choices, and "Keep both" adds the Drive copy as a profile', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => void (d.settings.ownerName = 'Phone name'));
  await page.request.post('/api/assets', { data: buildAsset({ name: 'PC asset' }) });
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.reload();
  const conflict = page.getByTestId('sync-conflict');
  await expect(conflict).toContainText('Nothing has been overwritten');
  await expect(conflict.getByRole('button')).toHaveText(['Merge both copies…', 'Keep this computer’s copy', 'Keep the Google Drive copy', 'Keep both']);
  await expect(page.getByRole('button', { name: 'Sync now' })).toHaveCount(0);
  await conflict.getByRole('button', { name: 'Keep both' }).click();
  await expect(page.getByRole('status')).toHaveText(`Kept both. The Google Drive copy is now the profile ${profile.name} (Drive copy).`);
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-state', 'synced');
  // Tidy up the extra profile.
  const tiles = (await (await page.request.get('/api/profiles')).json()) as { id: string; name: string }[];
  const copy = tiles.find((t) => t.name === `${profile.name} (Drive copy)`)!;
  await signIn(page.request, { ...profile, id: copy.id });
  expect((await page.request.delete(`/api/profiles/${copy.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: copy.name } })).status()).toBe(204);
});

test('merge both copies, choosing a version where the same record changed on both', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  // Different changes on each side, plus the owner's name changed on both.
  await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => {
    d.settings.ownerName = 'Name from the phone';
    d.assets.push({ ...buildAsset({ name: 'Phone asset' }), id: 'phone-asset' });
  });
  await page.request.put('/api/settings', { data: { ownerName: 'Name from the PC' } });
  await page.request.post('/api/assets', { data: buildAsset({ name: 'PC asset' }) });
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.goto('/#/overview');
  await page.goto('/#/settings');

  await page.getByRole('button', { name: 'Merge both copies…' }).click();
  await expect(page.getByTestId('merge-summary')).toHaveText(
    '1 change from Google Drive and 1 from this computer will be kept. 1 record was changed on both: choose which version to keep.',
  );
  const conflict = page.getByTestId('merge-conflict');
  await expect(page.getByRole('group', { name: 'Preferences: Preferences' })).toHaveAttribute('data-testid', 'merge-conflict');
  const row = conflict.getByRole('row', { name: /ownerName/ });
  await expect(row.getByRole('cell')).toHaveText(['Name from the PC', 'Name from the phone']);
  await expect(conflict.getByLabel('This computer')).toBeChecked();
  await conflict.getByLabel('Google Drive').check();
  await page.getByRole('button', { name: 'Merge and sync' }).click();
  await expect(page.getByRole('status')).toHaveText('Merged both copies and saved the result to Google Drive.');
  await expect(page.getByLabel('Your name')).toHaveValue('Name from the phone');
  await page.goto('/#/assets');
  await expect(page.getByRole('link', { name: 'PC asset' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Phone asset' })).toBeVisible();
});

test('refusing on Google\'s page shows why, and HeirFolder stays disconnected', async ({ page, profile, owner, google }) => {
  void owner;
  await google.set({ deny: true });
  await openSettings(page, profile);
  await page.getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(page.getByTestId('sync-connect-error')).toHaveText('Google Drive was not connected: access was not allowed.');
  await expect(page.getByRole('button', { name: 'Connect Google Drive' })).toBeVisible();
});

test('a sync problem is shown in Settings without leaving the page', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  await page.request.post('/api/assets', { data: buildAsset() });
  await google.fail(0, 3, '/drive/');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.getByTestId('sync-problem')).toContainText("Couldn't reach Google Drive");
});

test('disconnect from Settings', async ({ page, profile, owner }) => {
  void owner;
  await connectAndSync(page, profile);
  await page.getByRole('button', { name: 'Disconnect Google Drive' }).click();
  await expect(page.getByRole('status')).toHaveText('Disconnected from Google Drive. Your profiles are still on this computer.');
  await expect(page.getByRole('button', { name: 'Connect Google Drive' })).toBeVisible();
});

// Sharing with family from Settings: a family passphrase is shared with that person's Google account.
test('@smoke share a family member\'s access in Google Drive, then stop', async ({ page, profile, owner, google }) => {
  void owner;
  await signIn(page.request, profile);
  const family = new FamilySettingsPage(page);
  await family.goto();
  // Not synced yet: no share button, and a pointer to sync.
  await expect(page.getByTestId('share-needs-sync')).toBeVisible();
  await expect(family.item('Family').getByRole('button', { name: 'Share in Google Drive…' })).toHaveCount(0);

  await page.getByTestId('drive-sync').getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(page.getByTestId('sync-account')).toHaveText(`Connected as ${FAKE_ACCOUNT}.`);
  await page.getByRole('button', { name: 'Sync this profile' }).click();
  await expect(page.getByTestId('sync-status')).toHaveAttribute('data-state', 'synced');
  await page.reload();
  await expect(page.getByTestId('share-needs-sync')).toHaveCount(0);

  const item = family.item('Family');
  await item.getByRole('button', { name: 'Share in Google Drive…' }).click();
  const email = item.getByLabel('Family’s Google account');
  await expect(email).toBeFocused();
  await email.fill('maria');
  await item.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.locator(`#share-family-family-email-error`)).toHaveText('Enter an email address like maria@gmail.com');
  await email.fill('maria@example.com');
  await item.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Shared with maria@example.com in Google Drive.');
  await expect(family.item('Family').getByTestId('family-share')).toContainText('Shared in Google Drive with maria@example.com.');
  await expect(family.item('Family').getByTestId('share-missing')).toBeHidden();
  expect((await google.vaultFile(profile.id))!.sharedWith.map((p) => p.emailAddress)).toEqual(['maria@example.com']);

  await family.item('Family').getByRole('button', { name: 'Stop sharing' }).click();
  await expect(page.getByRole('status')).toHaveText('Stopped sharing with maria@example.com.');
  await expect(family.item('Family').getByTestId('family-share')).toHaveCount(0);
  expect((await google.vaultFile(profile.id))!.sharedWith).toEqual([]);
});

test('a slow Google doesn\'t hold up moving between pages, however often Settings is opened', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  const family = new FamilySettingsPage(page);
  await family.item('Family').getByRole('button', { name: 'Share in Google Drive…' }).click();
  await family.item('Family').getByLabel('Family’s Google account').fill('maria@example.com');
  await family.item('Family').getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Shared with maria@example.com in Google Drive.');

  // Settings asks Google whether each share still stands. More visits than a browser has connections.
  await google.set({ delayMs: 15_000 });
  const nav = page.getByRole('navigation', { name: 'Main' });
  const heading = page.getByRole('heading', { level: 1 });
  await nav.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(heading).toHaveText('Overview');
  for (let visit = 0; visit < 8; visit++) {
    const check = page.waitForRequest('**/api/family-passphrases/sharing');
    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await check;
    await nav.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(heading).toHaveText('Overview');
  }
  await google.set({ delayMs: 0 });
});

test('stop syncing from Settings leaves the copy in Google Drive', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  await page.getByRole('button', { name: 'Stop syncing this profile' }).click();
  await expect(page.getByRole('status')).toHaveText('This profile is no longer synced. Its copy in Google Drive was left there.');
  await expect(page.getByRole('button', { name: 'Sync this profile' })).toBeVisible();
  expect(await google.vaultFile(profile.id)).toBeTruthy();
});

/** Open the vault shared by `profile` as a family member, in a window that isn't signed in. */
async function openShared(page: Page, google: FakeGoogleControl, profile: TempProfile): Promise<string> {
  await google.set({ pick: [(await google.vaultFile(profile.id))!.id] });
  await page.request.delete('/api/session');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
  await page.getByRole('button', { name: 'Choose the shared vault' }).click();
  const name = `Shared ${profile.name}`.slice(0, 40);
  const form = page.locator('#open-shared');
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Family passphrase').fill(profile.familyPassphrase);
  await form.getByRole('button', { name: 'Open vault' }).click();
  await expect(page.getByTestId('shared-copy-message')).toBeVisible();
  return name;
}

/** Delete the family member's copy (the owner passphrase opens it too). */
async function deleteCopy(page: Page, profile: TempProfile, name: string): Promise<void> {
  const profiles = (await (await page.request.get('/api/profiles')).json()) as { id: string; name: string }[];
  const copy = profiles.find((p) => p.name === name)!;
  await signIn(page.request, { ...profile, id: copy.id });
  expect((await page.request.delete(`/api/profiles/${copy.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: name } })).status()).toBe(204);
}

test('@smoke a family member opens the vault shared with them, and sees when it was last refreshed', async ({ page, profile, owner, google }) => {
  await connectAndSync(page, profile);
  const source = (await google.vaultFile(profile.id))!;
  await google.set({ pick: [source.id] });
  await page.request.delete('/api/session');

  await page.goto('/');
  await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
  await expect(page.getByRole('heading', { name: 'Open a vault shared with me' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose the shared vault' }).click();
  // Google's (fake) picker hands the pick straight back.
  await expect(page.getByRole('heading', { name: 'Open the shared vault' })).toBeVisible();
  const name = `Shared ${profile.name}`.slice(0, 40);
  const form = page.locator('#open-shared');
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Family passphrase').fill(profile.familyPassphrase);
  await form.getByRole('button', { name: 'Open vault' }).click();

  const banner = page.getByTestId('shared-copy');
  await expect(banner.getByTestId('shared-copy-message')).toHaveText(`A copy of ${profile.name}’s vault, refreshed each time you open it.`);
  await expect(banner.getByTestId('shared-copy-refreshed')).toContainText('Last refreshed');
  await banner.getByRole('button', { name: 'Refresh now' }).click();
  await expect(banner).toContainText('Refreshed.');

  // Clean up: the owner passphrase opens the copy too.
  const profiles = (await (await owner.get('/api/profiles')).json()) as { id: string; name: string }[];
  const copy = profiles.find((p) => p.name === name)!;
  await page.request.post('/api/session', { data: { profileId: copy.id, passphrase: profile.ownerPassphrase } });
  expect((await page.request.delete(`/api/profiles/${copy.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: copy.name } })).status()).toBe(204);
});

test('when the owner stops sharing, the family member keeps the copy and is told', async ({ page, profile, owner, google }) => {
  void owner;
  await connectAndSync(page, profile);
  const source = (await google.vaultFile(profile.id))!;
  const name = await openShared(page, google, profile);

  await google.trash(source.id);
  const banner = page.getByTestId('shared-copy');
  await banner.getByRole('button', { name: 'Refresh now' }).click();
  await expect(banner.getByTestId('shared-copy-message')).toHaveText(
    `The vault ${profile.name} shared with you can’t be reached any more. This copy is kept, as it was when it was last refreshed.`,
  );
  await expect(banner).toHaveClass(/warning/);
  await page.goto('/#/assets');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assets & debts');
  await deleteCopy(page, profile, name);
});

test('when the owner removes their passphrase, refreshing locks the family member out', async ({ page, profile, owner, google }) => {
  await connectAndSync(page, profile);
  const name = await openShared(page, google, profile);

  const before = (await google.vaultFile(profile.id))!.content;
  expect((await owner.post('/api/family-passphrases', { data: { name: 'Maria', passphrase: 'maria-passphrase-789' } })).status()).toBe(201);
  expect((await owner.delete('/api/family-passphrases/family')).status()).toBe(204);
  expect((await owner.post('/api/sync/now')).status()).toBe(200);
  expect((await google.vaultFile(profile.id))!.content).not.toBe(before);

  await page.getByTestId('shared-copy').getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText('The vault was re-locked by its owner. Sign in again.')).toBeVisible();
  const login = new LoginPage(page);
  await login.chooseProfile(name);
  await login.unlock(profile.familyPassphrase);
  await expect(login.errorSummary).toHaveText('That passphrase is not correct');
  await login.unlock('maria-passphrase-789');
  await expect(page.getByTestId('role-badge')).toHaveText('Family · read only');
  await deleteCopy(page, profile, name);
});

test('picking nothing in Google\'s file picker comes back to the launch screen and says so', async ({ page, owner, google }) => {
  void owner;
  await google.set({ pick: [] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
  await page.getByRole('button', { name: 'Choose the shared vault' }).click();
  await expect(page.getByTestId('shared-problem')).toHaveText('No file was picked. Choose the vault file that was shared with you.');
});
