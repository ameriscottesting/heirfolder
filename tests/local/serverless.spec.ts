import { readFile } from 'node:fs/promises';
import { test as base, expect, type Page } from '@playwright/test';
import { buildAsset, buildImportCsv, buildImportRow, buildProfile, uid } from '../data/factories';
import { AppShell, AssetFormPage, AssetListPage, ImportPage, LoginPage, NewProfilePage, SettingsPage } from '../pages';
import { FAKE_RATES_PHONE_ORIGIN, LOCAL_URL, TEST_TODAY } from '../support/constants';
import { createVaultFile } from '../../src/server/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';

/**
 * The serverless build: what the Android app will run. The page is served as plain files with no
 * API behind it, so everything (sign-in, roles, validation, encryption, storage) happens in the
 * page. Each test gets a fresh browser context, so storage starts empty: a first launch.
 *
 * The same page objects as the desktop tests drive it, which is the point: same screens, same
 * behaviour, different engine underneath.
 */

interface Fixtures {
  /** A profile created through the first-run screen; the page is left signed in as its owner. */
  profile: ReturnType<typeof buildProfile>;
  shell: AppShell;
  loginPage: LoginPage;
  newProfile: NewProfilePage;
  assetForm: AssetFormPage;
  assetList: AssetListPage;
  importPage: ImportPage;
  /** Every request the page made that left the page's own origin. */
  offOrigin: string[];
}

const test = base.extend<Fixtures>({
  offOrigin: async ({ page }, use) => {
    const seen: string[] = [];
    page.on('request', (req) => {
      if (!req.url().startsWith(LOCAL_URL) && !req.url().startsWith('blob:') && !req.url().startsWith('data:')) seen.push(req.url());
    });
    await use(seen);
  },
  page: async ({ page }, use) => {
    // The same frozen date as the desktop tests, so date rules match.
    await page.clock.setFixedTime(new Date(`${TEST_TODAY}T12:00:00`));
    await use(page);
  },
  shell: async ({ page }, use) => use(new AppShell(page)),
  loginPage: async ({ page }, use) => use(new LoginPage(page)),
  newProfile: async ({ page }, use) => use(new NewProfilePage(page)),
  assetForm: async ({ page }, use) => use(new AssetFormPage(page)),
  assetList: async ({ page }, use) => use(new AssetListPage(page)),
  importPage: async ({ page }, use) => use(new ImportPage(page)),
  profile: async ({ page, newProfile, shell }, use) => {
    const profile = buildProfile();
    await page.goto('/');
    await expect(newProfile.heading).toHaveText('Create your profile');
    await newProfile.create(profile);
    await expect(shell.roleBadge).toHaveText('Owner');
    await use(profile);
  },
});

/** The raw contents of the app's storage (IndexedDB), as saved on the device. */
async function storedFiles(page: Page): Promise<Record<string, string>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, string>>((resolve, reject) => {
        const open = indexedDB.open('kinfolio');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const files = open.result.transaction('files').objectStore('files');
          const out: Record<string, string> = {};
          const cursor = files.openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (!c) return resolve(out);
            out[String(c.key)] = String(c.value);
            c.continue();
          };
        };
      }),
  );
}

test.describe('Serverless build (Android engine)', () => {
  test('first launch: create a profile and land on the overview @smoke', async ({ profile, shell, page }) => {
    await expect(shell.profileName).toHaveText(profile.name);
    await expect(page).toHaveURL(/#\/overview$/);
  });

  test('an item added on the phone is still there after the app is closed and reopened', async ({ profile, assetForm, assetList, loginPage, page }) => {
    const item = buildAsset();
    await assetForm.gotoNew();
    await assetForm.fill({ name: item.name, value: '1,250.00' });
    await assetForm.submitAdd.click();
    await expect(page).toHaveURL(/#\/assets\//);

    // Reloading is like closing the app: the vault stays on the device, the session doesn't.
    await page.reload();
    await expect(loginPage.tile(profile.name)).toBeVisible();
    await loginPage.chooseProfile(profile.name);
    await loginPage.unlock(profile.ownerPassphrase);
    // Signed in once the URL changes; then straight on, without waiting for the overview to
    // finish loading: the newer page must win.
    await expect(page).toHaveURL(/#\/overview$/);
    await assetList.goto();
    await expect(assetList.row(item.name)).toBeVisible();
  });

  test('only encrypted data is stored on the device', async ({ profile, assetForm, page }) => {
    const secretName = `Secret account ${uid()}`;
    await assetForm.gotoNew();
    await assetForm.fill({ name: secretName, value: '99.00' });
    await assetForm.submitAdd.click();
    await expect(page).toHaveURL(/#\/assets\//);

    const files = await storedFiles(page);
    const vault = Object.entries(files).find(([name]) => name.endsWith('.kinfolio.json'));
    expect(vault, 'a vault file was saved').toBeTruthy();
    const [, text] = vault!;
    expect(JSON.parse(text)).toMatchObject({ format: 'kinfolio-vault', version: 2 });
    for (const secret of [secretName, profile.ownerPassphrase, profile.familyPassphrase]) {
      expect(Object.values(files).join('\n')).not.toContain(secret);
    }
  });

  test('the family passphrase opens the same vault read only', async ({ profile, shell, loginPage, page }) => {
    await shell.lockButton.click();
    await loginPage.chooseProfile(profile.name);
    await loginPage.unlock(profile.familyPassphrase);
    await expect(shell.roleBadge).toHaveText('Family · read only');
    await expect(page).toHaveURL(/#\/guide$/);
    await expect(shell.navLink('Settings')).toHaveCount(0);
  });

  test('a wrong passphrase is refused', async ({ profile, shell, loginPage }) => {
    await shell.lockButton.click();
    await loginPage.chooseProfile(profile.name);
    await loginPage.unlock('not-the-right-passphrase');
    await expect(loginPage.errorSummary).toHaveText('That passphrase is not correct');
    await expect(shell.roleBadge).toHaveCount(0);
  });

  test('validation is the same as on the desktop', async ({ profile: _, assetForm }) => {
    await assetForm.gotoNew();
    await assetForm.fill({ name: '', value: '1.00' });
    await assetForm.submitAdd.click();
    await expect(assetForm.errorSummary).toContainText('Some fields need attention');
    await expect(assetForm.errorFor('name')).not.toBeEmpty();
  });

  test('the import template downloads with no server', async ({ profile: _, importPage }) => {
    await importPage.goto();
    const [download] = await Promise.all([importPage.page.waitForEvent('download'), importPage.templateLink.click()]);
    expect(download.suggestedFilename()).toBe('heirfolder-assets-template.csv');
    const csv = await readFile(await download.path(), 'utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('Name');
  });

  test('a spreadsheet imports on the phone', async ({ profile: _, importPage, assetList, shell }) => {
    const name = `Imported savings ${uid()}`;
    await importPage.goto();
    await importPage.choose(buildImportCsv([buildImportRow({ name })]));
    await expect(importPage.summary).toHaveText('1 row is ready to import.');
    await importPage.importButton.click();
    await expect(shell.flash).toHaveText('Imported 1 item.');
    await expect(assetList.row(name)).toBeVisible();
  });

  test('nothing leaves the device', async ({ profile: _, assetForm, page, offOrigin }) => {
    await assetForm.gotoNew();
    await assetForm.fill({ name: `Offline ${uid()}`, value: '5.00' });
    await assetForm.submitAdd.click();
    await expect(page).toHaveURL(/#\/assets\//);
    expect(offOrigin).toEqual([]);
  });

  test('a vault file made on the PC opens on the phone @smoke', async ({ page, shell, loginPage }) => {
    // Made by the desktop app's own code (Node's crypto), copied over by hand.
    const { file } = await createVaultFile(JSON.stringify(buildDemoVault()), { owner: DEMO_PASSPHRASES.owner, nextOfKin: DEMO_PASSPHRASES.nextOfKin }, { name: 'scrypt', N: 1024, r: 8, p: 1 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open a vault file' }).click();
    await page.getByLabel('Vault file').setInputFiles({ name: 'demo.kinfolio.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.getByLabel('Name', { exact: true }).fill('Alex from the PC');
    await page.getByLabel('Passphrase').fill(DEMO_PASSPHRASES.owner);
    await page.getByRole('button', { name: 'Open vault' }).click();

    await expect(shell.roleBadge).toHaveText('Owner');
    await expect(shell.profileName).toHaveText('Alex from the PC');
    await expect(page.getByRole('table', { name: 'Totals by country' })).toBeVisible();

    // It's now kept on the phone: there after a restart, with the family passphrase too.
    await page.reload();
    await loginPage.chooseProfile('Alex from the PC');
    await loginPage.unlock(DEMO_PASSPHRASES.nextOfKin);
    await expect(shell.roleBadge).toHaveText('Family · read only');
  });

  test('a file that is not a vault is refused', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Open a vault file' }).click();
    await page.getByLabel('Vault file').setInputFiles({ name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from('{"shopping":"milk"}') });
    await page.getByLabel('Name', { exact: true }).fill('Not a vault');
    await page.getByLabel('Passphrase').fill('any-passphrase-at-all');
    await page.getByRole('button', { name: 'Open vault' }).click();
    await expect(page.locator('#open-vault-vault-error')).toHaveText('This is not an HeirFolder vault file');
  });

  test.describe('exchange rates', () => {
    const RATES = `${FAKE_RATES_PHONE_ORIGIN}/v2/rates**`;

    test('Update rates now fetches rates for the currencies in use @smoke', async ({ profile: _, assetForm, shell, page, offOrigin }) => {
      await assetForm.gotoNew();
      await assetForm.fill({ name: `Pounds ${uid()}`, value: '78.00', country: '🇬🇧 United Kingdom' });
      await assetForm.submitAdd.click();
      await expect(page).toHaveURL(/#\/assets\//);

      const settings = new SettingsPage(page);
      await page.goto('/#/settings');
      await settings.updateRatesNow.click();
      await expect(shell.flash).toHaveText('Exchange rates updated.');
      await expect(settings.gbpRate).toHaveValue('0.78');
      await expect(settings.ratesAsOf).toHaveValue('2026-11-20');
      await expect(settings.autoRatesStatus).toHaveText(`Updated from ${new URL(FAKE_RATES_PHONE_ORIGIN).host} with rates from 2026-11-20.`);
      // Only the currency codes are sent.
      expect(offOrigin).toEqual([`${FAKE_RATES_PHONE_ORIGIN}/v2/rates?base=USD&quotes=GBP`]);
    });

    test('signing in fetches them, and offline says why it could not', async ({ profile, assetForm, shell, loginPage, page }) => {
      await assetForm.gotoNew();
      await assetForm.fill({ name: `Pounds ${uid()}`, value: '78.00', country: '🇬🇧 United Kingdom' });
      await assetForm.submitAdd.click();
      await expect(page).toHaveURL(/#\/assets\//);
      const settings = new SettingsPage(page);

      await page.route(RATES, (route) => route.abort('internetdisconnected'));
      await page.goto('/#/settings');
      await settings.updateRatesNow.click();
      await expect(shell.flash).toHaveText("Couldn't update exchange rates.");
      await expect(settings.autoRatesStatus).toContainText("Couldn't reach the rate service. Check your internet connection");

      await page.unroute(RATES);
      await shell.lockButton.click();
      await loginPage.chooseProfile(profile.name);
      await loginPage.unlock(profile.ownerPassphrase);
      await expect(shell.roleBadge).toHaveText('Owner');
      await page.goto('/#/settings');
      await expect(settings.gbpRate).toHaveValue('0.78');
    });

    test('going to the background while sign-in waits for rates still locks', async ({ profile, assetForm, shell, loginPage, page }) => {
      await assetForm.gotoNew();
      await assetForm.fill({ name: `Pounds ${uid()}`, value: '78.00', country: '🇬🇧 United Kingdom' });
      await assetForm.submitAdd.click();
      await expect(page).toHaveURL(/#\/assets\//);
      await shell.lockButton.click();

      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(RATES, async (route) => {
        await held;
        await route.continue();
      });
      await loginPage.chooseProfile(profile.name);
      const asked = page.waitForRequest(RATES);
      await loginPage.unlock(profile.ownerPassphrase);
      await asked;
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      release();
      await expect(loginPage.tile(profile.name)).toBeVisible();
      await expect(shell.roleBadge).toHaveCount(0);
    });
  });

  test('locks when the app goes to the background', async ({ profile, page, shell, loginPage }) => {
    // What Android does when you switch apps or the screen turns off.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(loginPage.tile(profile.name)).toBeVisible();
    await expect(shell.roleBadge).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toHaveCount(0);
  });
});
