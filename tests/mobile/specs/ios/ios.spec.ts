import { $, browser, expect } from '@wdio/globals';
import { KinfolioApp, LaunchScreen } from '../../pages/app.js';

/**
 * iPhone only. The iPhone's web view ignores download links and window.print(), so Kinfolio hands
 * both to iOS (src/client/ios-files.ts and KinfolioFilesPlugin.swift): these tests check the share
 * sheet and the print panel really open, in iOS's own screens (the NATIVE_APP context).
 */
const app = new KinfolioApp();
const launch = new LaunchScreen(app);
const profile = { name: 'iPhone Test', ownerPassphrase: 'iphone-owner-passphrase', familyPassphrase: 'iphone-family-passphrase' };

/** An iOS element whose label is (or contains) any of these words. */
const anyLabel = (exact: string[], containing: string[] = []) =>
  $(`-ios predicate string:${[...exact.map((l) => `label == '${l}'`), ...containing.map((l) => `label CONTAINS '${l}'`)].join(' OR ')}`);

/** Close an iOS sheet with its own button, or swipe it away. */
async function closeSheet(labels: string[]): Promise<void> {
  const button = anyLabel(labels);
  if (await button.isExisting()) await button.click();
  else await browser.execute('mobile: swipe', { direction: 'down' });
  await browser.waitUntil(async () => !(await button.isExisting()), { timeout: 15_000, timeoutMsg: 'The sheet did not close' });
}

describe('Kinfolio on iPhone', () => {
  before(async () => {
    await app.freshStart();
    await launch.createProfile(profile);
    await expect(app.roleBadge()).toHaveText('Owner');
  });

  beforeEach(async () => {
    // A failed test can leave us in iOS's own screens: every test starts in the web view.
    await app.web();
  });

  it("has Kinfolio's native file plugin, which downloads and printing go through", async () => {
    const native = await browser.execute(() => {
      const cap = (window as unknown as { Capacitor?: { getPlatform(): string; isPluginAvailable(name: string): boolean; PluginHeaders?: { name: string }[] } }).Capacitor;
      return { platform: cap?.getPlatform(), files: cap?.isPluginAvailable('KinfolioFiles'), plugins: cap?.PluginHeaders?.map((p) => p.name) };
    });
    console.log(`Native side: ${JSON.stringify(native)}`);
    expect(native.platform).toBe('ios');
    expect(native.files).toBe(true);
  });

  it('downloads the CSV template through the share sheet', async () => {
    await app.go('#/assets/import');
    await $('a=Download the template (CSV)').click();
    await app.native();
    // The sheet names the file, and offers to save it to Files.
    await expect(anyLabel(['Save to Files'], ['kinfolio-assets-template'])).toBeExisting({ wait: 30_000 });
    await closeSheet(['Close', 'Cancel']);
    await app.web();
    await app.expectHeading(1, 'Import assets & debts');
  });

  it('prints the Family guide through the print panel', async () => {
    await app.go('#/guide');
    await app.button('Print this guide').click();
    await app.native();
    await expect(anyLabel(['Print', 'Printer', 'Select Printer', 'Options'])).toBeExisting({ wait: 30_000 });
    await closeSheet(['Cancel', 'Close']);
    await app.web();
    await app.expectHeading(1, 'Family guide');
  });

  it("doesn't offer Google Drive yet (its sign-in comes in a later version)", async () => {
    await app.go('#/settings');
    await app.expectHeading(1, 'Settings');
    await expect($('[data-testid="drive-sync"]')).not.toBeDisplayed();
    await app.restart();
    await expect(app.tile(profile.name)).toBeDisplayed();
    await expect(app.button('Add from Google Drive')).not.toBeDisplayed();
  });
});
