/**
 * Creates (or resets) the "Demo" profile, filled with fictional sample data. Other profiles are untouched.
 *
 *   npm run vault:demo
 *   npm run vault:demo -- --data-dir .tmp/test-data --fresh     (what the test run uses)
 *
 * --fresh empties the data folder first. It only works on folders under .tmp/, so it can never
 * wipe real profiles.
 */
import { rmSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildDemoVault, DEMO_PASSPHRASES } from '../src/core/demo-data.js';
import { ProfileRegistry } from '../src/server/profiles.js';

const { values } = parseArgs({
  options: { 'data-dir': { type: 'string' }, fresh: { type: 'boolean', default: false } },
});
const dataDir = resolve(values['data-dir'] ?? process.env.KINFOLIO_DATA_DIR ?? 'data');

if (values.fresh) {
  const rel = relative(resolve('.tmp'), dataDir);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    console.error(`--fresh only empties folders inside .tmp/ (got ${dataDir}).`);
    process.exit(1);
  }
  rmSync(dataDir, { recursive: true, force: true });
}

const profile = await new ProfileRegistry(dataDir).writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
console.log(`"${profile.name}" profile written to ${dataDir}`);
console.log(`  Owner passphrase:       ${DEMO_PASSPHRASES.owner}`);
console.log(`  Next-of-kin passphrase: ${DEMO_PASSPHRASES.nextOfKin}`);
