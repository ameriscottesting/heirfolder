import { resolve } from 'node:path';

/**
 * The HeirFolder builds these tests drive. Both phones use the same app ID (Android's package name,
 * iOS's bundle ID). Paths can be overridden, e.g. to test a build downloaded from CI:
 *
 *   KINFOLIO_APK           the Android debug APK (default: the one Gradle builds)
 *   KINFOLIO_RELEASE_APK   the signed Android release APK
 *   KINFOLIO_IOS_APP       the iPhone simulator build, App.app (default: npm run ios:simulator's)
 */
export const APP_ID = 'io.github.ameriscottesting.kinfolio';

export const ANDROID_APK = resolve(process.env.KINFOLIO_APK ?? '../../mobile/android/app/build/outputs/apk/debug/app-debug.apk');
export const ANDROID_RELEASE_APK = resolve(process.env.KINFOLIO_RELEASE_APK ?? '../../mobile/android/app/build/outputs/apk/release/app-release.apk');
export const IOS_APP = resolve(process.env.KINFOLIO_IOS_APP ?? '../../mobile/ios/build/Build/Products/Debug-iphonesimulator/App.app');
