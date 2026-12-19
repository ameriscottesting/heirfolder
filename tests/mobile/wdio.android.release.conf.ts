import { ANDROID_RELEASE_APK } from './apps.js';
import { config as android } from './wdio.android.conf.js';

/**
 * The signed release APK, the one people install. It can't be inspected like the debug build
 * (a release build turns off WebView debugging), so these tests work through Android's own view
 * of the screen: the page's text is exposed to Android's accessibility tree.
 */
export const config: WebdriverIO.Config = {
  ...android,
  specs: ['./specs/android-release/**/*.spec.ts'],
  capabilities: [{ ...(android.capabilities as WebdriverIO.Capabilities[])[0], 'appium:app': ANDROID_RELEASE_APK }],
};
