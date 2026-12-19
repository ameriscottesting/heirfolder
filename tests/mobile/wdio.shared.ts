/**
 * What the Android and iPhone runs share: Appium + WebdriverIO, Mocha, one session at a time.
 * Each platform's config adds its capabilities and which spec folders it runs:
 *
 *   specs/shared    both phones: the same journeys through the same web view
 *   specs/android   Android only (adb, FLAG_SECURE, backups, Google sign-in plugin)
 *   specs/ios       iPhone only (share sheet, print panel)
 *
 * Playwright tests the screens (tests/local runs the same serverless build in Chromium). These
 * tests cover what only a real device has: installing and launching the app, the platform's own
 * security settings and sheets, going to the background, and data surviving the app being closed.
 */
export const shared: Omit<WebdriverIO.Config, 'capabilities'> = {
  runner: 'local',
  maxInstances: 1,
  framework: 'mocha',
  mochaOpts: { ui: 'bdd', timeout: 180_000 },
  reporters: ['spec'],
  logLevel: 'warn',
  outputDir: './logs',
  waitforTimeout: 20_000,
  connectionRetryTimeout: 300_000,
  connectionRetryCount: 2,
  afterTest: async (test, _context, { passed }) => {
    if (passed) return;
    await browser.saveScreenshot(`./logs/failure-${Date.now()}.png`).catch(() => undefined);
    // What the phone itself showed (native screens such as iOS's share sheet), in the CI log.
    const context = await browser.getContext().catch(() => undefined);
    await browser.switchContext('NATIVE_APP').catch(() => undefined);
    const source = await browser.getPageSource().catch((err: unknown) => `(no page source: ${String(err)})`);
    // A sheet iOS shows over the app comes last in the tree, so a long screen keeps both ends.
    const shown = source.length > 24_000 ? `${source.slice(0, 8_000)}\n…\n${source.slice(-16_000)}` : source;
    console.log(`--- Native screen when "${test.title}" failed ---\n${shown}\n---`);
    if (browser.isIOS) {
      const consoleLog = await browser.getLogs('safariConsole').catch(() => []);
      if (consoleLog.length) console.log(`--- Web page console ---\n${JSON.stringify(consoleLog.slice(-30), null, 1).slice(0, 8_000)}\n---`);
    }
    if (typeof context === 'string') await browser.switchContext(context).catch(() => undefined);
  },
};
