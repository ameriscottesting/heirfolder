import { $, browser, expect } from '@wdio/globals';
import { APP_ID } from '../../apps.js';

/**
 * The signed release APK on the emulator: it installs, starts, shows the first-run screen and
 * carries the version from the git tag. Everything else is the same code the debug build's
 * tests cover; this proves the release build itself (signing, no shrinking surprises) works.
 */
// The page's text as Android sees it. A phrase can appear more than once (the page's title and its
// heading both say "Create your profile"), so take the first match.
const text = (fragment: string) => $(`android=new UiSelector().textContains("${fragment}").instance(0)`);

describe('HeirFolder release APK', () => {
  it('starts on the first-run screen', async () => {
    await expect(text('Create your profile')).toBeDisplayed({ wait: 60_000 });
    await expect(text('kept on this device')).toBeDisplayed();
    expect(await browser.queryAppState(APP_ID)).toBe(4);
  });

  it('is a release build: not debuggable, with the version from the tag', async () => {
    const info = String(await browser.execute('mobile: shell', { command: 'dumpsys', args: ['package', APP_ID] }));
    const flags = /pkgFlags=\[([^\]]*)\]/.exec(info)?.[1] ?? '';
    expect(flags).not.toContain('DEBUGGABLE');
    const expected = process.env.KINFOLIO_VERSION_NAME ?? '0.0.0-dev';
    expect(/versionName=(\S+)/.exec(info)?.[1]).toBe(expected);
  });

  it('still blocks screenshots', async () => {
    const window = String(await browser.execute('mobile: shell', { command: 'dumpsys', args: ['window', 'windows'] }));
    const ours = window.split(/\n(?=\s*Window #)/).find((w) => w.includes(`${APP_ID}/`) && w.includes('MainActivity'));
    expect(ours).toBeDefined();
    expect(ours).toMatch(/\bSECURE\b/);
  });
});
