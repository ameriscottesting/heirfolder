import { resolve } from 'node:path';

/**
 * Appium + WebdriverIO, against the real Kinfolio APK on an Android emulator.
 *
 * Playwright tests the screens (tests/local runs the same serverless build in Chromium). These
 * tests cover what only a real device has: installing and launching the app, Android's own
 * security settings, going to the background, and data surviving the app being closed.
 *
 *   KINFOLIO_APK   path to the debug APK (default: the one Gradle builds)
 */
const apk = resolve(process.env.KINFOLIO_APK ?? '../../mobile/android/app/build/outputs/apk/debug/app-debug.apk');

export const APP_ID = 'io.github.ameriscottesting.kinfolio';

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['./specs/**/*.spec.ts'],
  maxInstances: 1,
  capabilities: [
    {
      platformName: 'Android',
      'appium:automationName': 'UiAutomator2',
      'appium:app': apk,
      'appium:appPackage': APP_ID,
      'appium:appActivity': '.MainActivity',
      // Every spec file starts from a fresh install: no profiles, empty storage.
      'appium:fullReset': true,
      'appium:newCommandTimeout': 240,
      'appium:ensureWebviewsHavePages': true,
    },
  ],
  services: [
    [
      'appium',
      {
        args: {
          // adb_shell: read Android's own view of the app (dumpsys) to check its security flags.
          // chromedriver_autodownload: fetch the driver that matches the emulator's WebView.
          allowInsecure: '*:adb_shell,*:chromedriver_autodownload',
        },
        logPath: './logs',
      },
    ],
  ],
  framework: 'mocha',
  mochaOpts: { ui: 'bdd', timeout: 180_000 },
  reporters: ['spec'],
  logLevel: 'warn',
  outputDir: './logs',
  waitforTimeout: 20_000,
  connectionRetryTimeout: 180_000,
  connectionRetryCount: 2,
  afterTest: async (_test, _context, { passed }) => {
    if (!passed) await browser.saveScreenshot(`./logs/failure-${Date.now()}.png`).catch(() => undefined);
  },
};
