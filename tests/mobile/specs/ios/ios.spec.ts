import { $, $$, browser, expect } from '@wdio/globals';
import { KinfolioApp, LaunchScreen } from '../../pages/app.js';

/**
 * iPhone only. The iPhone's web view ignores download links and window.print(), so HeirFolder hands
 * both to iOS (src/client/ios-files.ts and KinfolioFilesPlugin.swift): these tests check the share
 * sheet and the print panel really open, in iOS's own screens (the NATIVE_APP context). Google
 * sign-in for Drive sync opens in Apple's sign-in sheet (KinfolioGooglePlugin.swift).
 */
const app = new KinfolioApp();
const launch = new LaunchScreen(app);
const profile = { name: 'iPhone Test', ownerPassphrase: 'iphone-owner-passphrase', familyPassphrase: 'iphone-family-passphrase' };

/** iOS elements whose label is (or contains) any of these words. A sheet can show several. */
const withLabel = (exact: string[], containing: string[] = []) =>
  `-ios predicate string:${[...exact.map((l) => `label == '${l}'`), ...containing.map((l) => `label CONTAINS '${l}'`)].join(' OR ')}`;

/** iOS fills its sheets from another process, which on CI's Intel Mac can take over 30 seconds. */
async function expectNative(selector: string, what: string): Promise<void> {
  await browser.waitUntil(async () => (await $$(selector).length) > 0, { timeout: 120_000, timeoutMsg: `${what} never appeared` });
}

/**
 * Close an iOS sheet with its own button, or swipe it away. A sheet can ignore a tap while it's
 * still opening, which is slow on a busy Mac, so tap again (as a person would) until it has gone.
 */
async function closeSheet(labels: string[]): Promise<void> {
  if ((await $$(withLabel(labels)).length) === 0) await browser.execute('mobile: swipe', { direction: 'down' });
  await browser.waitUntil(async () => {
    const buttons = $$(withLabel(labels));
    if ((await buttons.length) === 0) return true;
    // It can go between being found and being tapped: the next look settles it.
    await buttons[0].click().catch(() => undefined);
    return false;
  }, { timeout: 60_000, interval: 3_000, timeoutMsg: 'The sheet did not close' });
}

describe('HeirFolder on iPhone', () => {
  before(async () => {
    await app.freshStart();
    await launch.createProfile(profile);
    await expect(app.roleBadge()).toHaveText('Owner');
  });

  beforeEach(async () => {
    // A failed test can leave us in iOS's own screens: every test starts in the web view.
    await app.web();
  });

  it("has HeirFolder's native file plugin, which downloads and printing go through", async () => {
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
    await expectNative(withLabel(['Save to Files'], ['heirfolder-assets-template']), 'The share sheet');
    await closeSheet(['Close', 'Cancel']);
    await app.web();
    await app.expectHeading(1, 'Import assets & debts');
  });

  it('prints the Family guide through the print panel', async () => {
    await app.go('#/guide');
    await app.button('Print this guide').click();
    await app.native();
    await expectNative(withLabel(['Print', 'Printer', 'Select Printer', 'Options']), 'The print panel');
    await closeSheet(['Cancel', 'Close']);
    await app.web();
    await app.expectHeading(1, 'Family guide');
  });

  it('offers Google Drive sync in Settings (the native sign-in plugin is there)', async () => {
    await app.go('#/settings');
    await app.expectHeading(1, 'Settings');
    await expect($('[data-testid="drive-sync"]')).toBeDisplayed();
    await expect(app.button('Connect Google Drive')).toBeDisplayed();
  });

  it("opens Google's sign-in in Apple's sheet; cancelling it leaves Drive unconnected", async () => {
    await app.button('Connect Google Drive').click();
    await app.native();
    // Google's page inside the sheet is a deep tree: keep each look at the screen short, so a
    // slow page can't stall the search for the sheet's own Cancel button.
    await browser.updateSettings({ snapshotMaxDepth: 30, customSnapshotTimeout: 5 });
    // ASWebAuthenticationSession's sheet, with Google's page in it and a Cancel button of its own.
    await expectNative(withLabel(['Cancel']), "Google's sign-in sheet");
    await closeSheet(['Cancel']);
    await browser.updateSettings({ snapshotMaxDepth: 50, customSnapshotTimeout: 15 });
    await app.web();
    await expect($('[data-testid="drive-sync"]')).toHaveText(expect.stringContaining('sign-in was cancelled'));
    await expect(app.button('Connect Google Drive')).toBeDisplayed();
  });

  it('offers to add a profile from Google Drive on the launch screen', async () => {
    await app.restart();
    await expect(app.tile(profile.name)).toBeDisplayed();
    await expect(app.button('Add from Google Drive')).toBeDisplayed();
  });
});
