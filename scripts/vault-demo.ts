/** Creates a vault filled with fictional sample data. Usage: npm run vault:demo [-- <path>] */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildDemoVault, DEMO_PASSPHRASES } from '../src/server/demo-data.js';
import { VaultStore } from '../src/server/vault-store.js';

const path = resolve(process.argv[2] ?? process.env.KINFOLIO_VAULT ?? 'data/vault.kinfolio.json');
mkdirSync(dirname(path), { recursive: true });
VaultStore.create(path, buildDemoVault(), DEMO_PASSPHRASES);
console.log(`Demo vault written to ${path}`);
console.log(`  Owner passphrase:       ${DEMO_PASSPHRASES.owner}`);
console.log(`  Next-of-kin passphrase: ${DEMO_PASSPHRASES.nextOfKin}`);
