import { useLocalTransport } from './api.js';
import { IndexedDbStorage } from './idb-storage.js';
import { ApiError, createApi } from '../core/api.js';
import { ProfileRegistry } from '../core/profiles.js';
import { webCrypto } from '../core/web-crypto.js';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { DEFAULT_RATES_URL } from '../core/rate-feed.js';
import { vaultRateUpdater } from '../core/rate-updater.js';
import { GOOGLE_DRIVE } from '../core/drive.js';
import { PhoneGoogleAccount, type GoogleBridge } from '../core/phone-google.js';
import { SyncEngine } from '../core/sync.js';
import { SharedCopies } from '../core/shared-copies.js';
import { useIosFiles } from './ios-files.js';

/**
 * Set at build time for the test build only (scripts/build-local.ts): every Google address points
 * at the fake Google, and tests supply their own sign-in in place of Android's.
 */
declare const __GOOGLE_BASE__: string;
/** Set for the test build only, like __GOOGLE_BASE__: the fake exchange rate service's address. */
declare const __RATES_URL__: string;

/**
 * Serverless mode: HeirFolder's API (src/core/api.ts) runs inside the page, with vaults kept in
 * IndexedDB and encryption from Web Crypto. This is how the Android app will run.
 *
 * The session token lives only in this variable, so closing or reloading the app locks it.
 * Requests and responses are copied through JSON, exactly as they would be over HTTP, so the
 * page can never hold (or change) the API's own objects.
 */

const storage = new IndexedDbStorage();
const profiles = new ProfileRegistry(storage, webCrypto);

/** Today in the device's own time zone, as YYYY-MM-DD. */
function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Google Drive sync, where there's a way to sign in to Google: the phone app's own (the native
 * KinfolioGoogle plugin, on Android and iPhone), or in the test build a stand-in the test provides.
 * In a plain browser, or a phone build without a Google client ID, there's none and Settings
 * leaves sync out.
 */
function googleBridge(): GoogleBridge | null {
  if (__GOOGLE_BASE__) return (window as unknown as { __kinfolioGoogleBridge?: GoogleBridge }).__kinfolioGoogleBridge ?? null;
  return Capacitor.isPluginAvailable('KinfolioGoogle') ? registerPlugin<GoogleBridge>('KinfolioGoogle') : null;
}

/**
 * Google's sign-in screen is a separate screen (Android's account picker, the iPhone's sign-in
 * sheet), so the app can go to the background while it's open. That mustn't lock the app halfway through connecting: while an interactive sign-in is
 * open, backgrounding doesn't lock.
 */
let googleSignInOpen = false;
const native = googleBridge();
const bridge: GoogleBridge | null = native && {
  authorize: async (options) => {
    if (options.interactive) googleSignInOpen = true;
    try {
      return await native.authorize(options);
    } finally {
      if (options.interactive) googleSignInOpen = false;
    }
  },
};
const account = bridge
  ? new PhoneGoogleAccount(storage, bridge, __GOOGLE_BASE__ ? `${__GOOGLE_BASE__}/revoke` : 'https://oauth2.googleapis.com/revoke')
  : null;
const sync = account
  ? new SyncEngine({
    storage,
    profiles,
    account,
    drive: { endpoints: __GOOGLE_BASE__ ? { api: `${__GOOGLE_BASE__}/drive/v3`, upload: `${__GOOGLE_BASE__}/upload/drive/v3` } : GOOGLE_DRIVE },
    pushDelayMs: __GOOGLE_BASE__ ? 200 : undefined,
  })
  : undefined;

const shared = account
  ? new SharedCopies({
    storage,
    profiles,
    account,
    drive: { endpoints: __GOOGLE_BASE__ ? { api: `${__GOOGLE_BASE__}/drive/v3`, upload: `${__GOOGLE_BASE__}/upload/drive/v3` } : GOOGLE_DRIVE },
  })
  : undefined;
const api = createApi({
  profiles,
  today,
  sync,
  shared,
  // The same automatic exchange rates as on the desktop: at the owner's sign-in and on demand.
  // The rate service dates its rates in UTC, so "not in the future" is checked against the UTC
  // date: in the evening in the Americas that's already tomorrow.
  rateUpdaterFor: (store) =>
    vaultRateUpdater(store, { url: __RATES_URL__ || DEFAULT_RATES_URL, today: () => new Date().toISOString().slice(0, 10) }),
});
let session: string | undefined;

const copy = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

useLocalTransport(async (method, path, body) => {
  const res = await api({
    method,
    path,
    session,
    body: async () => {
      const parsed = copy(body ?? {});
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new ApiError(400, 'Body must be a JSON object');
      }
      return parsed as Record<string, unknown>;
    },
  });
  if (res.session !== undefined) session = res.session ?? undefined;
  // Signing in can wait a few seconds for the network. If the app went to the background in the
  // meantime there was no session to lock yet, so lock it now.
  if (res.session && document.visibilityState === 'hidden') await lockNow();
  return { status: res.status, body: copy(res.body) };
});

/**
 * Lock as soon as the app goes to the background (another app, the home screen, the screen
 * turning off). The decrypted data leaves memory and the screen goes back to the launch screen, so
 * whoever picks the phone up next needs a passphrase. On Android the app also blocks screenshots
 * and the recent-apps preview (MainActivity.java); on iPhone it covers the app-switcher preview
 * (KinfolioViewController.swift).
 */
async function lockNow(): Promise<void> {
  if (!session || googleSignInOpen) return;
  const ending = session;
  session = undefined;
  await api({ method: 'DELETE', path: '/api/session', session: ending, body: async () => ({}) });
  // Re-render: with no session, the app shows the launch screen in place of the data.
  history.replaceState(null, '', location.pathname + location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void lockNow();
});
// Capacitor's own "app went to the background" event, on Android and iPhone.
document.addEventListener('pause', () => void lockNow());

// iPhone: downloads and printing go through iOS's share sheet and print panel.
useIosFiles();
