import { ANDROID_APK, APP_ID } from './apps.js';
import { shared } from './wdio.shared.js';

/** The Android debug APK on an emulator, with UiAutomator2. */
export const config: WebdriverIO.Config = {
  ...shared,
  specs: ['./specs/shared/**/*.spec.ts', './specs/android/**/*.spec.ts'],
  capabilities: [
    {
      platformName: 'Android',
      'appium:automationName': 'UiAutomator2',
      'appium:app': ANDROID_APK,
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
};
