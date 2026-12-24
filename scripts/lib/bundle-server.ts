import { resolve } from 'node:path';
import { build } from 'esbuild';
import { parseGoogleClient, type GoogleClient } from '../../src/server/google-auth.js';

/**
 * Bundle the desktop server (src/server/launcher.ts and everything it imports) into one CommonJS
 * file, for the Windows and Mac apps. The text of Google's client file in KINFOLIO_GOOGLE_CLIENT is
 * built in, if it's set, so Google Drive sync needs no set-up.
 */
export async function bundleServer(outfile: string): Promise<void> {
  let googleClient: GoogleClient | null = null;
  if (process.env.KINFOLIO_GOOGLE_CLIENT) {
    const parsed = parseGoogleClient(process.env.KINFOLIO_GOOGLE_CLIENT);
    if (typeof parsed === 'string') throw new Error(`KINFOLIO_GOOGLE_CLIENT: ${parsed}`);
    googleClient = parsed;
  }
  console.log(googleClient ? 'Google Drive sign-in is built in.' : 'No KINFOLIO_GOOGLE_CLIENT: Google Drive sync will need google-client.json in the data folder.');
  await build({
    entryPoints: [resolve(import.meta.dirname, '../../src/server/launcher.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile,
    // Read in src/server/launcher.ts.
    define: { BUILT_IN_GOOGLE_CLIENT: JSON.stringify(googleClient) },
    legalComments: 'none',
    logLevel: 'warning',
  });
}
