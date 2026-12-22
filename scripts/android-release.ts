import { readFileSync } from 'node:fs';
import { androidVersion, keytoolSha1, signerSha1 } from './lib/android-release.js';

/**
 * Used by CI when building the Android release APK.
 *
 *   tsx scripts/android-release.ts version <git ref>
 *       prints KINFOLIO_VERSION_NAME=… and KINFOLIO_VERSION_CODE=… (for $GITHUB_ENV)
 *   tsx scripts/android-release.ts check-signer <apksigner output file> <keytool output file>
 *       fails unless the APK is signed with the key Google sign-in was registered with
 */
const [command, ...args] = process.argv.slice(2);

if (command === 'version') {
  const { name, code } = androidVersion(args[0] ?? '');
  console.log(`KINFOLIO_VERSION_NAME=${name}`);
  console.log(`KINFOLIO_VERSION_CODE=${code}`);
} else if (command === 'check-signer') {
  const signed = signerSha1(readFileSync(args[0], 'utf8'));
  const expected = keytoolSha1(readFileSync(args[1], 'utf8'));
  if (signed !== expected) {
    console.error(`The APK is signed with ${signed}, not HeirFolder's key ${expected}. Google sign-in would fail.`);
    process.exit(1);
  }
  console.log(`The APK is signed with HeirFolder's key (SHA-1 ${expected}).`);
} else {
  console.error('Usage: android-release.ts version <ref> | check-signer <apksigner output> <keytool output>');
  process.exit(2);
}
