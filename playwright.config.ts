import { defineConfig, devices } from '@playwright/test';
import {
  FAKE_GOOGLE_CLIENT_ID, FAKE_GOOGLE_PHONE_PORT, FAKE_GOOGLE_PHONE_URL, FAKE_GOOGLE_PORT, FAKE_GOOGLE_URL, SYNC_DATA_DIR, SYNC_PORT, SYNC_URL,
} from './tests/support/constants';
import { BASE_URL, LOCAL_URL, FAKE_RATES_PHONE_ORIGIN, FAKE_RATES_PHONE_PORT, FAKE_RATES_PHONE_URL, FAKE_RATES_ORIGIN, FAKE_RATES_PORT, FAKE_RATES_URL, PORT, STORAGE_STATE, TEST_DATA_DIR, TEST_TODAY } from './tests/support/constants';

/**
 * Test projects run in this order:
 *
 *   setup ─► baseline ─► api, chromium, firefox, webkit, mobile ─► global-state (teardown of baseline)
 *   local (on its own)
 *   sync-api ─► sync (on their own server)
 *
 * - setup:        signs in once per role and saves the session (storage state).
 * - baseline:     read-only checks of exact figures against the untouched seed data.
 * - api / browsers / mobile: run in parallel. Tests only ever change data they created
 *                 themselves, so they can't interfere with each other.
 * - global-state: changes shared settings (exchange rates, reporting currency), so it runs
 *                 last, serially, and restores everything it touches. It's wired up as the
 *                 "teardown" of baseline, which Playwright runs only after every project that
 *                 depends on baseline has finished.
 * - local:        the serverless build (what the Android app runs) on a phone-sized Chromium,
 *                 served as plain files with no API. Every test starts with empty storage.
 * - sync-api, sync: Google Drive sync, against a fake Google, on an HeirFolder server of their own.
 *                 Connecting Google is a setting for the whole server, so these run one at a time.
 */

const authed = (role: keyof typeof STORAGE_STATE) => STORAGE_STATE[role];
const browserTests = { testDir: './tests/e2e', dependencies: ['baseline'], testIgnore: /baseline|global-state/ };

export default defineConfig({
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  // On CI each browser job writes a "blob" report; a later job merges them into one HTML report.
  reporter: process.env.CI ? [['list'], ['github'], ['blob']] : [['list'], ['html', { open: 'never' }]],
  expect: { timeout: 5_000 },
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    testIdAttribute: 'data-testid',
  },
  projects: [
    { name: 'setup', testDir: './tests', testMatch: /auth\.setup\.ts/ },
    {
      name: 'baseline',
      testDir: './tests/e2e',
      testMatch: /baseline\.spec\.ts/,
      dependencies: ['setup'],
      teardown: 'global-state',
      use: { ...devices['Desktop Chrome'], storageState: authed('owner') },
    },
    { name: 'api', testDir: './tests/api', dependencies: ['baseline'] },
    { name: 'chromium', ...browserTests, use: { ...devices['Desktop Chrome'], storageState: authed('owner') } },
    { name: 'firefox', ...browserTests, use: { ...devices['Desktop Firefox'], storageState: authed('owner') } },
    { name: 'webkit', ...browserTests, use: { ...devices['Desktop Safari'], storageState: authed('owner') } },
    {
      // Your family is likely to open the guide on a phone.
      name: 'mobile',
      testDir: './tests/e2e',
      testMatch: /family\.spec\.ts|login\.spec\.ts/,
      dependencies: ['baseline'],
      use: { ...devices['Pixel 7'], storageState: authed('family') },
    },
    {
      // The serverless build: the API, encryption and vaults all run in the page.
      name: 'local',
      testDir: './tests/local',
      use: { ...devices['Pixel 7'], baseURL: LOCAL_URL },
    },
    {
      name: 'sync-api',
      testDir: './tests/sync',
      testMatch: /\.api\.spec\.ts/,
      fullyParallel: false,
      use: { baseURL: SYNC_URL },
    },
    {
      name: 'sync',
      testDir: './tests/sync',
      testIgnore: /\.api\.spec\.ts/,
      fullyParallel: false,
      dependencies: ['sync-api'],
      use: { ...devices['Desktop Chrome'], baseURL: SYNC_URL },
    },
    {
      name: 'global-state',
      testDir: './tests/e2e',
      testMatch: /global-state\.spec\.ts/,
      fullyParallel: false,
      use: { ...devices['Desktop Chrome'], storageState: authed('owner') },
    },
  ],
  webServer: [
    {
      // The serverless build as plain files (rebuilt first, so it's never stale).
      // This is the test build: Google and the rate service are the phone tests' own fakes.
      command: 'npm run build:local && npx tsx tests/support/local-server-cli.ts',
      url: LOCAL_URL,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 60_000,
      env: { KINFOLIO_GOOGLE_BASE_URL: FAKE_GOOGLE_PHONE_URL, KINFOLIO_RATES_URL: FAKE_RATES_PHONE_URL },
    },
    {
      command: 'npx tsx tests/support/fake-google-cli.ts',
      url: `${FAKE_GOOGLE_PHONE_URL}/__google/health`,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 30_000,
      env: { FAKE_GOOGLE_PORT: String(FAKE_GOOGLE_PHONE_PORT) },
    },
    {
      // An offline fake of the exchange rate service, so no test touches the internet.
      command: 'npx tsx tests/support/fake-rates-cli.ts',
      url: `${FAKE_RATES_ORIGIN}/__hits`,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 30_000,
      env: { FAKE_RATES_PORT: String(FAKE_RATES_PORT) },
    },
    {
      // The phone build's own fake rate service.
      command: 'npx tsx tests/support/fake-rates-cli.ts',
      url: `${FAKE_RATES_PHONE_ORIGIN}/__hits`,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 30_000,
      env: { FAKE_RATES_PORT: String(FAKE_RATES_PHONE_PORT) },
    },
    {
      // An offline fake of Google's sign-in and Drive, for the sync tests.
      command: 'npx tsx tests/support/fake-google-cli.ts',
      url: `${FAKE_GOOGLE_URL}/__google/health`,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 30_000,
      env: { FAKE_GOOGLE_PORT: String(FAKE_GOOGLE_PORT) },
    },
    {
      // The sync tests' own HeirFolder, signing in to the fake Google.
      command: `npx tsx scripts/vault-demo.ts --data-dir ${SYNC_DATA_DIR} --fresh && npx tsx src/server/index.ts`,
      url: `${SYNC_URL}/api/health`,
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 60_000,
      env: {
        PORT: String(SYNC_PORT),
        KINFOLIO_DATA_DIR: SYNC_DATA_DIR,
        KINFOLIO_MAX_PROFILES: '500',
        KINFOLIO_TODAY: TEST_TODAY,
        KINFOLIO_RATES_URL: 'off',
        KINFOLIO_GOOGLE_BASE_URL: FAKE_GOOGLE_URL,
        KINFOLIO_GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
        KINFOLIO_SYNC_DELAY_MS: '200',
      },
    },
    {
      // A fresh data folder with only the fictional demo profile, for every run.
      command: `npx tsx scripts/vault-demo.ts --data-dir ${TEST_DATA_DIR} --fresh && npx tsx src/server/index.ts`,
      url: `${BASE_URL}/api/health`,
      // Set PW_REUSE_SERVER=1 to run against a server you started yourself (handy for debugging).
      reuseExistingServer: !!process.env.PW_REUSE_SERVER,
      timeout: 60_000,
      env: {
        PORT: String(PORT),
        KINFOLIO_DATA_DIR: TEST_DATA_DIR,
        // Tests add profiles with unique names in parallel; the folder is emptied before each run.
        KINFOLIO_MAX_PROFILES: '500',
        KINFOLIO_TODAY: TEST_TODAY,
        KINFOLIO_RATES_URL: FAKE_RATES_URL,
        KINFOLIO_RATES_TIMEOUT_MS: '2000',
      },
    },
  ],
});
