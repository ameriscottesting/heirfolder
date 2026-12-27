import { APP_ID, IOS_APP } from './apps.js';
import { shared } from './wdio.shared.js';

/**
 * The iPhone simulator build, with Appium's XCUITest driver (macOS + Xcode only).
 *
 *   KINFOLIO_IOS_UDID           the simulator to use (CI picks one with scripts/ios-simulator.ts
 *                               pick); without it, Appium looks for an "iPhone 17"
 *   KINFOLIO_WDA_DERIVED_DATA   where CI already built WebDriverAgent; without it, Appium builds it
 */
const udid = process.env.KINFOLIO_IOS_UDID;
const wda = process.env.KINFOLIO_WDA_DERIVED_DATA;

export const config: WebdriverIO.Config = {
  ...shared,
  specs: ['./specs/shared/**/*.spec.ts', './specs/ios/**/*.spec.ts'],
  // Room for the app to be launched more than once on a slow Mac (KinfolioApp.freshStart).
  mochaOpts: { ...shared.mochaOpts, timeout: 480_000 },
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
      // WebDriverAgent, Appium's helper app: CI builds it first; otherwise the first session does.
      ...(wda ? { 'appium:usePrebuiltWDA': true, 'appium:derivedDataPath': wda } : {}),
      'appium:wdaLaunchTimeout': 600_000,
      'appium:wdaConnectionTimeout': 600_000,
      'appium:simulatorStartupTimeout': 300_000,
      'appium:webviewConnectTimeout': 30_000,
      'appium:webviewConnectRetries': 20,
      // On iOS 27 the web view's pages reach the remote debugger under an app entry that Appium
      // doesn't match to our bundle ID, so look at every inspectable app on the simulator. Only
      // HeirFolder runs there, so this can't pick up anything else.
      'appium:additionalWebviewBundleIds': ['*'],
      // The web page's console (console.error from a failed share, say) for the failure log.
      'appium:showSafariConsoleLog': true,
    },
  ],
  // Debug logging: the remote debugger's raw page listings show why a web view isn't offered.
  services: [['appium', { logPath: './logs', args: { logLevel: 'debug' } }]],
};
