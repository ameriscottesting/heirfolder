import { browser, $, expect } from '@wdio/globals';
import { APP_ID, IOS_APP } from '../apps.js';

/**
 * The HeirFolder app on the phone, Android or iPhone. Its screens are a web page inside a web view
 * (Android's WebView, iOS's WKWebView), so most steps switch to the WEBVIEW context and use the
 * same accessible names as the Playwright page objects. Everything here works on both platforms;
 * platform-only checks (adb, the iOS share sheet) live in their own specs and use NATIVE_APP.
 */
export class KinfolioApp {
  /** Start from a fresh install: no profiles, empty storage, on the launch screen. */
  async freshStart(): Promise<void> {
    // Android's session already reinstalled the app (fullReset). On iPhone, Appium leaves the app
    // alone between spec files, so remove and reinstall it here.
    if (browser.isIOS) {
      await this.native();
      await browser.execute('mobile: terminateApp', { bundleId: APP_ID });
      await browser.execute('mobile: removeApp', { bundleId: APP_ID });
      await browser.execute('mobile: installApp', { app: IOS_APP });
      await this.launchOnIphone();
    }
    await this.web();
  }

  /**
   * Launch the app on the iPhone, trying again for a bit: right after installing, SpringBoard can
   * still call the app "unknown", and on a slow Mac iOS can give up on a launch after a minute.
   */
  private async launchOnIphone(): Promise<void> {
    let lastError: unknown;
    const launched = await browser.waitUntil(async () => {
      try {
        await browser.execute('mobile: launchApp', { bundleId: APP_ID });
        return true;
      } catch (err) {
        lastError = err;
        return false;
      }
    }, { timeout: 240_000, interval: 2_000 }).catch(() => false);
    if (!launched) throw lastError instanceof Error ? lastError : new Error(`HeirFolder didn’t launch: ${String(lastError)}`);
  }

  /** Switch into the app's WebView, waiting for it to load. */
  async web(): Promise<void> {
    // Asked again each time: right after a restart the list can still name the old process's web
    // view, then briefly none while the new one starts.
    let webview: string | undefined;
    await browser.waitUntil(async () => (webview = await this.kinfolioWebview()) !== undefined, { timeout: 60_000 }).catch(() => false);
    if (!webview) {
      // Say what the phone had instead: its contexts, and what was on its screen.
      const contexts = await browser.getContexts().catch(() => []);
      await browser.switchContext('NATIVE_APP').catch(() => undefined);
      const screen = await browser.getPageSource().catch((err: unknown) => String(err));
      throw new Error(`The app’s web view never appeared. Contexts: ${JSON.stringify(contexts)}\nScreen:\n${screen.slice(0, 6_000)}`);
    }
    await browser.switchContext(webview);
    await browser.waitUntil(
      async () => (await browser.execute(() => document.readyState)) === 'complete',
      { timeout: 30_000, timeoutMsg: 'The app’s page never finished loading' },
    );
  }

  /**
   * HeirFolder's own web view. After the app comes back from the background, an old WebView context
   * can still be listed for a moment: the newest one is last. On iPhone, Apple's Google sign-in
   * sheet is a web page too, and can outlive the sheet in the list: so there, only a page at
   * HeirFolder's own address (capacitor://localhost) counts.
   */
  private async kinfolioWebview(): Promise<string | undefined> {
    if (browser.isIOS) {
      const detailed = (await browser.execute('mobile: getContexts')) as { id: string; url?: string }[];
      const ours = detailed.filter((c) => c.id.startsWith('WEBVIEW') && (c.url ?? '').startsWith('capacitor://'));
      if (ours.length) return ours[ours.length - 1].id;
    }
    const contexts = await browser.getContexts();
    const webviews = contexts.map((c) => (typeof c === 'string' ? c : c.id)).filter((c) => c.startsWith('WEBVIEW'));
    return webviews[webviews.length - 1];
  }

  /** Wait until the phone reports the app in the foreground (state 4), bringing it back if needed. */
  async foreground(): Promise<void> {
    await browser.waitUntil(async () => {
      if ((await browser.queryAppState(APP_ID)) === 4) return true;
      await browser.activateApp(APP_ID);
      return false;
    }, { timeout: 30_000, interval: 1_000, timeoutMsg: 'HeirFolder never came back to the foreground' });
  }

  async native(): Promise<void> {
    await browser.switchContext('NATIVE_APP');
  }

  /** Send the app to the background (home screen), then bring it back. */
  async backgroundAndReturn(seconds = 3): Promise<void> {
    await this.native();
    await browser.execute('mobile: backgroundApp', { seconds });
    await this.foreground();
    await this.web();
  }

  /** Close the app completely and open it again, like swiping it away. */
  async restart(): Promise<void> {
    await this.native();
    await browser.terminateApp(APP_ID);
    if (browser.isIOS) await this.launchOnIphone();
    else await browser.activateApp(APP_ID);
    await this.foreground();
    await this.web();
  }

  heading(level: number, text: string) {
    return $(`h${level}=${text}`);
  }

  button(text: string) {
    return $(`button=${text}`);
  }

  /**
   * Press a form's button once the on-screen keyboard has gone. Pressing it takes the focus from the
   * field, which closes the keyboard and moves the page: on a slow phone the button was then no
   * longer under the press when it ended, so it had the focus but was never clicked.
   */
  async submit(text: string): Promise<void> {
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    let last = '';
    await browser.waitUntil(async () => {
      const now = await browser.execute(() => `${window.innerHeight} ${window.visualViewport?.height} ${window.visualViewport?.offsetTop} ${window.scrollY}`);
      const still = now === last;
      last = now;
      return still;
    }, { interval: 400, timeoutMsg: 'The page never stopped moving' });
    await this.button(text).click();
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

/**
 * How long a passphrase can take. Making a profile locks its key with both passphrases, and the family
 * passphrase and a wrong one are each tried against both key slots (owner first): two scrypt runs
 * each time. On a busy CI phone that can take longer than the default 20 s wait.
 */
export const TWO_SLOTS_MS = 60_000;

/** The first-run and unlock forms. */
export class LaunchScreen {
  constructor(private readonly app: KinfolioApp) {}

  async createProfile(p: { name: string; ownerPassphrase: string; familyPassphrase: string }): Promise<void> {
    await this.app.expectHeading(2, 'Create your profile');
    await this.app.field('new-profile-name').setValue(p.name);
    await this.app.field('new-profile-ownerPassphrase').setValue(p.ownerPassphrase);
    await this.app.field('new-profile-familyPassphrase').setValue(p.familyPassphrase);
    await this.app.submit('Create profile');
    await expect(this.app.roleBadge()).toHaveText('Owner', { wait: TWO_SLOTS_MS });
  }

  async unlock(name: string, passphrase: string): Promise<void> {
    await this.app.tile(name).click();
    await this.app.field('login-passphrase').setValue(passphrase);
    await this.app.submit('Unlock');
  }
}
