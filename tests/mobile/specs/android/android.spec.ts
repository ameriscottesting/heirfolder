import { $, browser, expect } from '@wdio/globals';
import { KinfolioApp, LaunchScreen } from '../../pages/app.js';
import { APP_ID } from '../../apps.js';

/**
 * Android only: what Android itself says about the app (through adb), and the Google sign-in
 * plugin that makes Drive sync possible on the phone.
 */
const app = new KinfolioApp();
const launch = new LaunchScreen(app);
const profile = { name: 'Android Test', ownerPassphrase: 'android-owner-passphrase', familyPassphrase: 'android-family-passphrase' };

/** Android's own description of the app, via adb. */
const shell = async (command: string, args: string[]) => String(await browser.execute('mobile: shell', { command, args }));

describe('HeirFolder on Android', () => {
  before(async () => {
    await app.freshStart();
    await launch.createProfile(profile);
    await expect(app.roleBadge()).toHaveText('Owner');
  });

  it('blocks screenshots and the recent-apps preview', async () => {
    const windows = await shell('dumpsys', ['window', 'windows']);
    const ours = windows.split(/\n(?=\s*Window #)/).find((w) => w.includes(`${APP_ID}/`) && w.includes('MainActivity'));
    expect(ours).toBeDefined();
    expect(ours).toMatch(/\bSECURE\b/);
  });

  it('is left out of Android backups', async () => {
    const pkg = await shell('dumpsys', ['package', APP_ID]);
    const flags = /pkgFlags=\[([^\]]*)\]/.exec(pkg)?.[1] ?? '';
    expect(flags).not.toContain('ALLOW_BACKUP');
  });

  it('offers to add a profile from Google Drive on the launch screen (the native sign-in plugin is there)', async () => {
    await app.restart();
    await expect(app.button('Add from Google Drive')).toBeDisplayed();
  });

  it('offers Google Drive sync in Settings', async () => {
    await launch.unlock(profile.name, profile.ownerPassphrase);
    await expect(app.roleBadge()).toHaveText('Owner');
    await app.go('#/settings');
    await expect($('[data-testid="drive-sync"]')).toBeDisplayed();
    await expect(app.button('Connect Google Drive')).toBeDisplayed();
  });
});
