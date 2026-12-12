/** Creates your real, empty vault. Prompts for both passphrases. Usage: npm run vault:new */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { MIN_PASSPHRASE_LENGTH } from '../src/server/crypto.js';
import { VaultStore } from '../src/server/vault-store.js';
import type { VaultData } from '../src/shared/types.js';

const path = resolve(process.env.KINFOLIO_VAULT ?? 'data/vault.kinfolio.json');
if (existsSync(path)) {
  console.error(`A vault already exists at ${path}. Move it first if you really want a new one.`);
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ownerName = (await rl.question('Your name: ')).trim();
const owner = await rl.question(`Your passphrase (${MIN_PASSPHRASE_LENGTH}+ characters): `);
const nextOfKin = await rl.question('Next-of-kin passphrase (different from yours): ');
rl.close();

const today = new Date().toISOString().slice(0, 10);
const data: VaultData = {
  schemaVersion: 1,
  settings: { ownerName, reportingCurrency: 'USD', reviewIntervalDays: 180, rateMaxAgeDays: 30 },
  rates: { asOf: today, usdTo: { USD: '1', GBP: '0.79', COP: '4000' } },
  assets: [],
  contacts: [],
  documents: [],
  guideSteps: [],
};

mkdirSync(dirname(path), { recursive: true });
VaultStore.create(path, data, { owner, nextOfKin });
console.log(`\nVault created at ${path}. Update the exchange rates on first sign-in.`);
console.log('Write the next-of-kin passphrase down and keep it with your will.');
