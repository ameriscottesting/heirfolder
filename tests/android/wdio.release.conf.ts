import { resolve } from 'node:path';
import { config as base } from './wdio.conf.js';

/**
 * The signed release APK, the one people install. It can't be inspected like the debug build
 * (a release build turns off WebView debugging), so these tests work through Android's own view
 * of the screen: the page's text is exposed to Android's accessibility tree.
 *
 *   KINFOLIO_RELEASE_APK   path to the release APK (default: the one Gradle builds)
 */
const apk = resolve(process.env.KINFOLIO_RELEASE_APK ?? '../../mobile/android/app/build/outputs/apk/release/app-release.apk');

export const config: WebdriverIO.Config = {
  ...base,
  specs: ['./release/**/*.spec.ts'],
  capabilities: [{ ...(base.capabilities as WebdriverIO.Capabilities[])[0], 'appium:app': apk }],
};
