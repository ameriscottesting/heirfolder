import { useLocalTransport } from './api.js';
import { IndexedDbStorage } from './idb-storage.js';
import { ApiError, createApi } from '../core/api.js';
import { ProfileRegistry } from '../core/profiles.js';
import { webCrypto } from '../core/web-crypto.js';

/**
 * Serverless mode: Kinfolio's API (src/core/api.ts) runs inside the page, with vaults kept in
 * IndexedDB and encryption from Web Crypto. This is how the Android app will run.
 *
 * The session token lives only in this variable, so closing or reloading the app locks it.
 * Requests and responses are copied through JSON, exactly as they would be over HTTP, so the
 * page can never hold (or change) the API's own objects.
 */

const profiles = new ProfileRegistry(new IndexedDbStorage(), webCrypto);

/** Today in the device's own time zone, as YYYY-MM-DD. */
function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const api = createApi({ profiles, today });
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
  return { status: res.status, body: copy(res.body) };
});

/**
 * Lock as soon as the app goes to the background (another app, the home screen, the screen
 * turning off). The decrypted data leaves memory and the screen goes back to the launch screen, so
 * whoever picks the phone up next needs a passphrase. On Android the app also blocks screenshots
 * and the recent-apps preview (MainActivity.java).
 */
async function lockNow(): Promise<void> {
  if (!session) return;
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
// Capacitor's own "app went to the background" event on Android.
document.addEventListener('pause', () => void lockNow());
