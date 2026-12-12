export const PORT = 4399;
export const BASE_URL = `http://localhost:${PORT}`;

/** The test server's clock is frozen on this date so date-based rules are predictable. */
export const TEST_TODAY = '2026-12-01';

/** Fictional demo passphrases — the same ones scripts/vault-demo.ts uses. */
export const PASSPHRASES = {
  owner: 'demo-owner-passphrase',
  family: 'demo-family-passphrase',
} as const;

export const STORAGE_STATE = {
  owner: '.auth/owner.json',
  family: '.auth/family.json',
} as const;

/** The offline fake exchange rate service the test server fetches from (tests/support/fake-rates-server.ts). */
export const FAKE_RATES_PORT = 4398;
export const FAKE_RATES_ORIGIN = `http://127.0.0.1:${FAKE_RATES_PORT}`;
export const FAKE_RATES_URL = `${FAKE_RATES_ORIGIN}/v2/rates?base=USD&quotes=GBP,COP`;
