import { test as base, expect, type Page } from '@playwright/test';
import { buildAsset, buildProfile } from '../data/factories';
import { AppShell, LoginPage, NewProfilePage } from '../pages';
import { FAKE_GOOGLE_PHONE_URL, LOCAL_URL, TEST_TODAY } from '../support/constants';
import { FakeGoogleControl } from '../support/fake-google-control';
import { FAKE_ACCOUNT } from '../support/fake-google-server';
import { createVaultFile } from '../../src/server/crypto';
import { buildDemoVault } from '../../src/core/demo-data';
import { profileSlug } from '../../src/shared/profiles';

/**
 * Google Drive sync in the phone build. It's the same sync code as the PC, with Android's sign-in
 * in place of the browser's. Android's sign-in isn't available in a browser, so each test gives the
 * page a stand-in (the "bridge") that asks the fake Google for tokens, the way the native plugin asks
 * Android. Like Android, it sends the app to the background while Google's screen is open.
 *
 * The real APK, with the real plugin, is checked by the Appium tests.
 */

interface Fixtures {
  google: FakeGoogleControl;
  /** Every request that left the page, other than to the fake Google. */
  elsewhere: string[];
  profile: ReturnType<typeof buildProfile>;
  shell: AppShell;
  loginPage: LoginPage;
}

/** Installed before the app starts: what the native KinfolioGoogle plugin does, against the fake Google. */
function installBridge(fakeGoogle: string): void {
  (window as unknown as { __kinfolioGoogleBridge: unknown }).__kinfolioGoogleBridge = {
    authorize: async (options: { interactive: boolean; clearToken?: string }) => {
      // Google's consent screen is another Android screen: HeirFolder goes to the background.
      if (options.interactive) document.dispatchEvent(new Event('pause'));
      const res = await fetch(`${fakeGoogle}/__google/authorize`, { method: 'POST', body: JSON.stringify(options) });
      const body = await res.json();
      if (!res.ok) throw Object.assign(new Error(body.message), { code: body.code });
      return body;
    },
  };
}

const test = base.extend<Fixtures>({
  google: async ({}, use) => {
    const google = await FakeGoogleControl.connect(FAKE_GOOGLE_PHONE_URL);
    await google.reset();
    await use(google);
    await google.dispose();
  },
  page: async ({ page, google }, use) => {
    void google;
    await page.clock.setFixedTime(new Date(`${TEST_TODAY}T12:00:00`));
    await page.addInitScript(installBridge, FAKE_GOOGLE_PHONE_URL);
    await use(page);
  },
  elsewhere: async ({ page }, use) => {
    const seen: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (![LOCAL_URL, FAKE_GOOGLE_PHONE_URL, 'blob:', 'data:'].some((ok) => url.startsWith(ok))) seen.push(url);
    });
    await use(seen);
  },
  shell: async ({ page }, use) => use(new AppShell(page)),
  loginPage: async ({ page }, use) => use(new LoginPage(page)),
  profile: async ({ page, shell }, use) => {
    const profile = buildProfile();
    await page.goto('/');
    await new NewProfilePage(page).create(profile);
    await expect(shell.roleBadge).toHaveText('Owner');
    await use(profile);
  },
});

// Every test here shares the phone tests' fake Google.
test.describe.configure({ mode: 'serial' });

const sync = (page: Page) => page.getByTestId('drive-sync');

async function connectAndSync(page: Page, profileName: string): Promise<void> {
  await page.goto('/#/settings');
  await sync(page).getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(page.getByRole('status')).toHaveText(`Connected to Google Drive as ${FAKE_ACCOUNT}.`);
  await sync(page).getByRole('button', { name: 'Sync this profile' }).click();
  await expect(page.getByRole('status')).toHaveText(`${profileName} is now synced with Google Drive.`);
}

/** The PC's vault, already in Drive: a profile made on the computer and synced there. */
async function vaultFromThePc(google: FakeGoogleControl) {
  const pc = { name: `PC profile ${Math.random().toString(36).slice(2, 7)}`, owner: 'pc-owner-passphrase', family: 'pc-family-passphrase' };
  const data = buildDemoVault();
  data.settings.ownerName = 'Made on the PC';
  const { file } = await createVaultFile(JSON.stringify(data), { owner: pc.owner, nextOfKin: pc.family }, { name: 'scrypt', N: 1024, r: 8, p: 1 });
  const id = profileSlug(pc.name);
  const uploaded = await google.addVault(`${id}.kinfolio.json`, JSON.stringify(file, null, 2), pc.name);
  return { ...pc, id, fileId: uploaded.id };
}

test.describe('Google Drive sync on the phone', () => {
  test('open a vault someone shared, through Google\'s file picker, and see when it was refreshed', async ({ page, google }) => {
    const pc = await vaultFromThePc(google);
    await google.set({ pick: [pc.fileId] });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
    await page.getByRole('button', { name: 'Choose the shared vault' }).click();
    const form = page.locator('#open-shared');
    await form.getByLabel('Name').fill('Shared with me');
    await form.getByLabel('Family passphrase').fill(pc.family);
    await form.getByRole('button', { name: 'Open vault' }).click();
    await expect(page.getByTestId('shared-copy-message')).toHaveText(`A copy of ${pc.name}’s vault, refreshed each time you open it.`);
    const copies = (await google.files()).filter((f) => f.appProperties.kinfolioSharedCopy === 'true');
    expect(copies).toHaveLength(1);
  });

  test('a copy not refreshed for over 3 months reminds them to refresh it', async ({ page, google, loginPage }) => {
    const pc = await vaultFromThePc(google);
    await google.set({ pick: [pc.fileId] });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
    await page.getByRole('button', { name: 'Choose the shared vault' }).click();
    const form = page.locator('#open-shared');
    await form.getByLabel('Name').fill('Shared with me');
    await form.getByLabel('Family passphrase').fill(pc.family);
    await form.getByRole('button', { name: 'Open vault' }).click();
    const banner = page.getByTestId('shared-copy');
    await expect(banner.getByTestId('shared-copy-message')).toBeVisible();
    await expect(banner.getByTestId('shared-copy-reminder')).toHaveCount(0);

    // 91 days on, they open it again, and Google Drive can't be reached: the copy is still the old one.
    await page.clock.setFixedTime(new Date(`${TEST_TODAY}T12:00:00`).getTime() + 91 * 86_400_000);
    await google.fail(503, 50);
    await page.reload();
    await loginPage.chooseProfile('Shared with me');
    await loginPage.unlock(pc.family);
    await expect(banner.getByTestId('shared-copy-reminder')).toHaveText(`This copy hasn’t been refreshed for over 3 months. Choose Refresh now while you’re online. If it still can’t refresh, ask ${pc.name} whether they still share it with you.`);
    await expect(banner).toHaveClass(/warning/);

  });

  test('picking nothing in Google\'s file picker says so', async ({ page, google }) => {
    await google.set({ pick: [] });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open a vault shared with me' }).click();
    await page.getByRole('button', { name: 'Choose the shared vault' }).click();
    await expect(page.getByTestId('shared-problem')).toHaveText('No file was picked');
  });

  test('connect from Settings and sync the profile @smoke', async ({ page, profile, google, elsewhere }) => {
    await connectAndSync(page, profile.name);
    await expect(sync(page).getByTestId('sync-status')).toHaveAttribute('data-state', 'synced');
    const file = await google.vaultFile(profileSlug(profile.name));
    expect(JSON.parse(file!.content)).toMatchObject({ format: 'kinfolio-vault', version: 2 });
    expect(file?.content).not.toContain(profile.name);
    expect(elsewhere, 'only Google, nothing else').toEqual([]);
  });

  test('Google\'s sign-in screen doesn\'t lock the app halfway through connecting', async ({ page, profile, shell }) => {
    await connectAndSync(page, profile.name);
    await expect(shell.roleBadge).toHaveText('Owner');
  });

  test('add the PC\'s profile from Google Drive on the launch screen, then it keeps syncing', async ({ page, google, loginPage }) => {
    const pc = await vaultFromThePc(google);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add from Google Drive' }).click();
    await page.getByRole('button', { name: 'Connect Google Drive' }).click();
    await page.getByRole('button', { name: pc.name }).click();
    await expect(page.getByLabel('Name')).toHaveValue(pc.name);
    await page.getByLabel('Passphrase').fill(pc.owner);
    await page.getByRole('button', { name: 'Add profile' }).click();
    await expect(page).toHaveURL(/#\/overview$/);

    // The PC adds something; Sync now on the phone brings it over.
    await google.editOnAnotherDevice(pc.id, pc.owner, (d) => d.assets.push({ ...buildAsset({ name: 'Added on the PC' }), id: 'pc-1' }));
    await page.goto('/#/settings');
    await expect(sync(page).getByTestId('sync-status')).toHaveAttribute('data-state', 'synced');
    await sync(page).getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByRole('status')).toHaveText('Synced with Google Drive.');
    await page.goto('/#/assets');
    await expect(page.getByRole('link', { name: 'Added on the PC' })).toBeVisible();
    void loginPage;
  });

  test('a wrong passphrase for a Drive vault is refused and nothing is added', async ({ page, google, loginPage }) => {
    const pc = await vaultFromThePc(google);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add from Google Drive' }).click();
    await page.getByRole('button', { name: 'Connect Google Drive' }).click();
    await page.getByRole('button', { name: pc.name }).click();
    await page.getByLabel('Passphrase').fill('not-the-passphrase');
    await page.getByRole('button', { name: 'Add profile' }).click();
    await expect(page.getByText('That passphrase does not open this vault')).toBeVisible();
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(loginPage.tile(pc.name)).toHaveCount(0);
  });

  test('a vault already on the phone isn\'t offered again', async ({ page, profile }) => {
    await connectAndSync(page, profile.name);
    await new AppShell(page).lockButton.click();
    await page.getByRole('button', { name: 'Add from Google Drive' }).click();
    await expect(page.getByTestId('drive-empty')).toBeVisible();
  });

  test('refusing on Google\'s screen: the launch screen says why', async ({ page, google }) => {
    await google.set({ deny: true });
    await page.goto('/');
    await page.getByRole('button', { name: 'Add from Google Drive' }).click();
    await page.getByRole('button', { name: 'Connect Google Drive' }).click();
    await expect(page.getByTestId('drive-problem')).toHaveText('Google Drive was not connected: access was not allowed.');
  });

  test('changed on both devices: keep the Drive copy', async ({ page, profile, google }) => {
    await connectAndSync(page, profile.name);
    const id = profileSlug(profile.name);
    await google.editOnAnotherDevice(id, profile.ownerPassphrase, (d) => void (d.settings.ownerName = 'Name from the PC'));
    await page.goto('/#/settings');
    await page.getByLabel('Your name').fill('Name from the phone');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status')).toHaveText('Settings saved.');
    await sync(page).getByRole('button', { name: 'Sync now' }).click();
    await expect(sync(page).getByTestId('sync-problem')).toBeVisible();
    await page.goto('/#/overview');
    await page.goto('/#/settings');
    const conflict = sync(page).getByTestId('sync-conflict');
    await expect(conflict.getByRole('button')).toHaveText(['Merge both copies…', 'Keep this phone’s copy', 'Keep the Google Drive copy', 'Keep both']);
    await conflict.getByRole('button', { name: 'Keep the Google Drive copy' }).click();
    await expect(page.getByRole('status')).toHaveText('Kept the Google Drive copy.');
    await expect(page.getByLabel('Your name')).toHaveValue('Name from the PC');
  });

  test('changed on both devices: merge, keeping the phone\'s name and the PC\'s new asset', async ({ page, profile, google }) => {
    await connectAndSync(page, profile.name);
    const id = profileSlug(profile.name);
    await google.editOnAnotherDevice(id, profile.ownerPassphrase, (d) => {
      d.settings.ownerName = 'Name from the PC';
      d.assets.push({ ...buildAsset({ name: 'PC asset' }), id: 'pc-asset' });
    });
    await page.goto('/#/settings');
    await page.getByLabel('Your name').fill('Name from the phone');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status')).toHaveText('Settings saved.');
    await sync(page).getByRole('button', { name: 'Sync now' }).click();
    await expect(sync(page).getByTestId('sync-problem')).toBeVisible();
    await page.goto('/#/overview');
    await page.goto('/#/settings');
    await sync(page).getByRole('button', { name: 'Merge both copies…' }).click();
    await expect(page.getByTestId('merge-summary')).toHaveText(
      '1 change from Google Drive and 0 from this phone will be kept. 1 record was changed on both: choose which version to keep.',
    );
    await expect(page.getByTestId('merge-conflict').getByLabel('This phone')).toBeChecked();
    await page.getByRole('button', { name: 'Merge and sync' }).click();
    await expect(page.getByRole('status')).toHaveText('Merged both copies and saved the result to Google Drive.');
    await expect(page.getByLabel('Your name')).toHaveValue('Name from the phone');
    await page.goto('/#/assets');
    await expect(page.getByRole('link', { name: 'PC asset' })).toBeVisible();
  });

  test('access taken back in Google: Settings asks to connect again', async ({ page, profile, google }) => {
    await connectAndSync(page, profile.name);
    await google.revokeAll();
    await google.fail(401, 1, '/drive/');
    await sync(page).getByRole('button', { name: 'Sync now' }).click();
    await expect(sync(page).getByTestId('sync-problem')).toBeVisible();
    await page.goto('/#/overview');
    await page.goto('/#/settings');
    await expect(sync(page).getByTestId('sync-connect-error')).toHaveText('Google sign-in has expired. Connect Google Drive again.');
    await expect(sync(page).getByRole('button', { name: 'Connect Google Drive' })).toBeVisible();
  });

  test('disconnect takes the permission back from Google', async ({ page, profile, google }) => {
    await connectAndSync(page, profile.name);
    await sync(page).getByRole('button', { name: 'Disconnect Google Drive' }).click();
    await expect(page.getByRole('status')).toHaveText('Disconnected from Google Drive. Your profiles are still on this phone.');
    const res = await fetch(`${FAKE_GOOGLE_PHONE_URL}/__google/authorize`, { method: 'POST', body: JSON.stringify({ interactive: false }) });
    expect((await res.json()).code).toBe('consent-required');
    void google;
  });
});

test('without a way to sign in to Google, there is no sync anywhere', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: LOCAL_URL });
  const page = await context.newPage();
  const profile = buildProfile();
  await page.goto('/');
  await new NewProfilePage(page).create(profile);
  await expect(new AppShell(page).roleBadge).toHaveText('Owner');
  await page.goto('/#/settings');
  await expect(page.getByRole('heading', { name: 'Preferences' })).toBeVisible();
  await expect(page.getByTestId('drive-sync')).toBeHidden();
  await new AppShell(page).lockButton.click();
  await expect(page.getByRole('button', { name: 'Add from Google Drive' })).toBeHidden();
  await context.close();
});
