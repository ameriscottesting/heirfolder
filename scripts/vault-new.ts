/**
 * Adds a profile with its own, empty, encrypted vault. Usage: npm run vault:new
 * You can also do this from the launch screen ("Add a profile"); both end up in the same place.
 */
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { buildEmptyVault } from '../src/core/empty-vault.js';
import { ProfileRegistry, ProfileValidationError } from '../src/server/profiles.js';
import { MIN_PASSPHRASE_LENGTH } from '../src/shared/profiles.js';

const dataDir = resolve(process.env.KINFOLIO_DATA_DIR ?? 'data');
const registry = new ProfileRegistry(dataDir);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const existing = await registry.list();
if (existing.length) console.log(`Existing profiles: ${existing.map((p) => p.name).join(', ')}\n`);
const name = (await rl.question('Profile name (shown on the launch screen, usually your full name): ')).trim();
const ownerPassphrase = await rl.question(`Your passphrase (${MIN_PASSPHRASE_LENGTH}+ characters): `);
const familyPassphrase = await rl.question('Next-of-kin passphrase (different from yours): ');
rl.close();

try {
  const profile = await registry.create({ name, ownerPassphrase, familyPassphrase }, buildEmptyVault(name));
  console.log(`\nProfile "${profile.name}" created in ${dataDir}. Start HeirFolder and pick its tile.`);
  console.log('Write the next-of-kin passphrase down and keep it with your will.');
} catch (err) {
  if (err instanceof ProfileValidationError) {
    for (const message of Object.values(err.fields)) console.error(`- ${message}`);
    process.exit(1);
  }
  throw err;
}
