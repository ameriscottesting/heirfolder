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
