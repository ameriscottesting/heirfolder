export const PORT = 4399;
export const BASE_URL = `http://localhost:${PORT}`;

/** The test server's clock is frozen on this date so date-based rules are predictable. */
export const TEST_TODAY = '2026-12-01';

/** The profile scripts/vault-demo.ts creates. Its data is the fictional "Alex Morgan" demo. */
export const DEMO_PROFILE = { id: 'demo', name: 'Demo' } as const;

/** The test server's data folder. Emptied and re-seeded with the demo profile at the start of every run. */
export const TEST_DATA_DIR = '.tmp/test-data';

/** Fictional demo passphrases — the same ones scripts/vault-demo.ts uses. */
export const PASSPHRASES = {
  owner: 'demo-owner-passphrase',
  family: 'demo-family-passphrase',
} as const;

/** A browser or API context with no cookies, i.e. signed out. */
export const NO_SESSION = { cookies: [], origins: [] };

export const STORAGE_STATE = {
  owner: '.auth/owner.json',
  family: '.auth/family.json',
} as const;

/** The offline fake exchange rate service the test server fetches from (tests/support/fake-rates-server.ts). */
export const FAKE_RATES_PORT = 4398;
export const FAKE_RATES_ORIGIN = `http://127.0.0.1:${FAKE_RATES_PORT}`;
export const FAKE_RATES_URL = `${FAKE_RATES_ORIGIN}/v2/rates?base=USD`;

/** A second fake rate service for the phone build's tests, so global-state's scenarios never reach them. */
export const FAKE_RATES_PHONE_PORT = 4393;
export const FAKE_RATES_PHONE_ORIGIN = `http://127.0.0.1:${FAKE_RATES_PHONE_PORT}`;
export const FAKE_RATES_PHONE_URL = `${FAKE_RATES_PHONE_ORIGIN}/v2/rates?base=USD`;

/** The serverless build (dist/local, built by npm run build:local) is served as plain files here. */
export const LOCAL_PORT = 4397;
export const LOCAL_URL = `http://localhost:${LOCAL_PORT}`;

/**
 * Google Drive sync tests run against their own HeirFolder server and their own fake Google
 * (tests/support/fake-google-server.ts), because connecting a Google account is a setting for the
 * whole app: it would get in the way of the other tests running at the same time.
 */
export const SYNC_PORT = 4396;
export const SYNC_URL = `http://localhost:${SYNC_PORT}`;
export const SYNC_DATA_DIR = '.tmp/sync-data';
export const FAKE_GOOGLE_PORT = 4395;
export const FAKE_GOOGLE_URL = `http://127.0.0.1:${FAKE_GOOGLE_PORT}`;
export const FAKE_GOOGLE_CLIENT_ID = 'kinfolio-tests.apps.googleusercontent.com';

/** A second fake Google for the phone build's tests (the "local" project), so they never share one with the sync tests. */
export const FAKE_GOOGLE_PHONE_PORT = 4394;
export const FAKE_GOOGLE_PHONE_URL = `http://127.0.0.1:${FAKE_GOOGLE_PHONE_PORT}`;
