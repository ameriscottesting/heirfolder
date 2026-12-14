import { $, browser, expect } from '@wdio/globals';
import { KinfolioApp, LaunchScreen } from '../pages/app.js';
import { APP_ID } from '../wdio.conf.js';

/**
 * The real Android app on an emulator. One spec file, one fresh install: the tests run in order
 * and build on each other (first launch, then a profile, then what happens to it).
 */
const app = new KinfolioApp();
const launch = new LaunchScreen(app);
const profile = {
  name: 'Android Test',
  ownerPassphrase: 'android-owner-passphrase',
  familyPassphrase: 'android-family-passphrase',
};

describe('Kinfolio on Android', () => {
  before(async () => {
    await app.web();
  });

  it('opens on the first-run screen after a fresh install', async () => {
    await app.expectHeading(2, 'Create your profile');
    await expect($('[data-testid="first-run-welcome"]')).toHaveText(expect.stringContaining('kept on this device'));
  });

  it('creates a profile and opens it as the owner', async () => {
    await launch.createProfile(profile);
    await expect(app.roleBadge()).toHaveText('Owner');
    await app.expectHeading(1, 'Overview');
  });

  it('locks when the app goes to the background', async () => {
    await app.backgroundAndReturn();
    // The lock runs when Android resumes the app, which can take a moment on a busy emulator.
    await expect(app.tile(profile.name)).toBeDisplayed({ wait: 20_000 });
    await expect(app.roleBadge()).not.toBeDisplayed();
  });

  it('keeps the profile after the app is closed, and the family passphrase opens it read only', async () => {
    await app.restart();
    await launch.unlock(profile.name, profile.familyPassphrase);
    await expect(app.roleBadge()).toHaveText('Family · read only');
  });

  it('a wrong passphrase is refused', async () => {
    await app.restart();
    await launch.unlock(profile.name, 'not-the-right-passphrase');
    await expect($('#login-summary')).toHaveText('That passphrase is not correct');
  });

  it('blocks screenshots and the recent-apps preview', async () => {
    const windows = await app.shell('dumpsys', ['window', 'windows']);
    const ours = windows.split(/\n(?=\s*Window #)/).find((w) => w.includes(`${APP_ID}/`) && w.includes('MainActivity'));
    expect(ours).toBeDefined();
    expect(ours).toMatch(/\bSECURE\b/);
  });

  it('is left out of Android backups', async () => {
    const pkg = await app.shell('dumpsys', ['package', APP_ID]);
    const flags = /pkgFlags=\[([^\]]*)\]/.exec(pkg)?.[1] ?? '';
    expect(flags).not.toContain('ALLOW_BACKUP');
  });

  it('turns the screen sideways without losing the form', async () => {
    await app.restart();
    await app.tile(profile.name).click();
    await app.field('login-passphrase').setValue('typed-before-rotating');
    await app.native();
    await browser.setOrientation('LANDSCAPE');
    await app.web();
    await expect(app.field('login-passphrase')).toHaveValue('typed-before-rotating');
    await app.native();
    await browser.setOrientation('PORTRAIT');
  });

  it('offers to add a profile from Google Drive on the launch screen (the native sign-in plugin is there)', async () => {
    await app.restart();
    await expect(app.button('Add from Google Drive')).toBeDisplayed();
  });

  it('offers Google Drive sync in Settings', async () => {
    await launch.unlock(profile.name, profile.ownerPassphrase);
    await expect(app.roleBadge()).toHaveText('Owner');
    await browser.execute(() => { location.hash = '#/settings'; });
    await expect($('[data-testid="drive-sync"]')).toBeDisplayed();
    await expect(app.button('Connect Google Drive')).toBeDisplayed();
  });
});
