import { browser, $, expect } from '@wdio/globals';
import { APP_ID } from '../wdio.conf.js';

/**
 * The Kinfolio app on the device. Its screens are a web page inside a WebView, so most steps
 * switch to the WEBVIEW context and use the same accessible names as the Playwright page objects;
 * Android-level checks use the NATIVE_APP context or adb.
 */
export class KinfolioApp {
  /** Switch into the app's WebView, waiting for it to load. */
  async web(): Promise<void> {
    await browser.waitUntil(
      async () => (await browser.getContexts()).some((c) => String(typeof c === 'string' ? c : c.id).startsWith('WEBVIEW')),
      { timeout: 60_000, timeoutMsg: 'The app’s WebView never appeared' },
    );
    // After the app comes back from the background, an old WebView context can still be listed
    // for a moment: the newest one is last.
    const contexts = await browser.getContexts();
    const webviews = contexts.map((c) => (typeof c === 'string' ? c : c.id)).filter((c) => c.startsWith('WEBVIEW'));
    await browser.switchContext(webviews[webviews.length - 1]);
    await browser.waitUntil(
      async () => (await browser.execute(() => document.readyState)) === 'complete',
      { timeout: 30_000, timeoutMsg: 'The app’s page never finished loading' },
    );
  }

  /** Wait until Android reports the app in the foreground (state 4), bringing it back if needed. */
  async foreground(): Promise<void> {
    await browser.waitUntil(async () => {
      if ((await browser.queryAppState(APP_ID)) === 4) return true;
      await browser.activateApp(APP_ID);
      return false;
    }, { timeout: 30_000, interval: 1_000, timeoutMsg: 'Kinfolio never came back to the foreground' });
  }

  async native(): Promise<void> {
    await browser.switchContext('NATIVE_APP');
  }

  /** Android's own description of the app, via adb. */
  async shell(command: string, args: string[]): Promise<string> {
    return String(await browser.execute('mobile: shell', { command, args }));
  }

  /** Send the app to the background (home screen), then bring it back. */
  async backgroundAndReturn(seconds = 2): Promise<void> {
    await this.native();
    await browser.execute('mobile: backgroundApp', { seconds });
    await this.foreground();
    await this.web();
  }

  /** Close the app completely and open it again, like swiping it away. */
  async restart(): Promise<void> {
    await this.native();
    await browser.terminateApp(APP_ID);
    await browser.activateApp(APP_ID);
    await this.foreground();
    await this.web();
  }

  heading(level: number, text: string) {
    return $(`h${level}=${text}`);
  }

  button(text: string) {
    return $(`button=${text}`);
  }

  field(id: string) {
    return $(`#${id}`);
  }

  roleBadge() {
    return $('[data-testid="role-badge"]');
  }

  tile(name: string) {
    return $(`.profile-tile*=${name}`);
  }

  /** Open a screen of the app by its address, e.g. #/assets. */
  async go(hash: string): Promise<void> {
    await browser.execute((h) => { location.hash = h; }, hash);
  }

  /** How wide the page is compared with the screen: wider means it scrolls sideways. */
  async pageWidth(): Promise<{ page: number; screen: number }> {
    return browser.execute(() => ({ page: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth }));
  }

  async expectHeading(level: number, text: string): Promise<void> {
    await expect(this.heading(level, text)).toBeDisplayed();
  }
}

/** The first-run and unlock forms. */
export class LaunchScreen {
  constructor(private readonly app: KinfolioApp) {}

  async createProfile(p: { name: string; ownerPassphrase: string; familyPassphrase: string }): Promise<void> {
    await this.app.expectHeading(2, 'Create your profile');
    await this.app.field('new-profile-name').setValue(p.name);
    await this.app.field('new-profile-ownerPassphrase').setValue(p.ownerPassphrase);
    await this.app.field('new-profile-familyPassphrase').setValue(p.familyPassphrase);
    await this.app.button('Create profile').click();
  }

  async unlock(name: string, passphrase: string): Promise<void> {
    await this.app.tile(name).click();
    await this.app.field('login-passphrase').setValue(passphrase);
    await this.app.button('Unlock').click();
  }
}
