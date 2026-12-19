import { APP_ID, IOS_APP } from './apps.js';
import { shared } from './wdio.shared.js';

/**
 * The iPhone simulator build, with Appium's XCUITest driver (macOS + Xcode only).
 *
 *   KINFOLIO_IOS_UDID   the simulator to use (CI picks one with scripts/ios-simulator.ts pick);
 *                       without it, Appium looks for an "iPhone 17"
 */
const udid = process.env.KINFOLIO_IOS_UDID;

export const config: WebdriverIO.Config = {
  ...shared,
  specs: ['./specs/shared/**/*.spec.ts', './specs/ios/**/*.spec.ts'],
  capabilities: [
    {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:app': IOS_APP,
      'appium:bundleId': APP_ID,
      ...(udid ? { 'appium:udid': udid } : { 'appium:deviceName': 'iPhone 17' }),
      // Appium leaves the app alone between spec files; each spec reinstalls it (KinfolioApp.freshStart)
      // so it starts with no profiles, like Android's full reset, without erasing the whole simulator.
      'appium:noReset': true,
      'appium:newCommandTimeout': 240,
      // The first session builds WebDriverAgent, Appium's helper app, which takes a few minutes.
      'appium:wdaLaunchTimeout': 600_000,
      'appium:wdaConnectionTimeout': 600_000,
      'appium:simulatorStartupTimeout': 300_000,
      'appium:webviewConnectTimeout': 30_000,
    },
  ],
  services: [['appium', { logPath: './logs' }]],
};
