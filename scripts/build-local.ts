/**
 * Builds HeirFolder's serverless web app into dist/local/: the same screens as the desktop app, with
 * the API, encryption and storage running in the page (see src/client/local-setup.ts). This folder
 * is what the Android app will ship.
 *
 *   npm run build:local
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { DEFAULT_RATES_URL } from '../src/core/rate-feed.js';

/**
 * KINFOLIO_GOOGLE_BASE_URL makes the test build: Google's addresses point at the fake Google
 * (tests/support/fake-google-server.ts). Never set it for a build that goes on a phone.
 */
const googleBase = (process.env.KINFOLIO_GOOGLE_BASE_URL ?? '').replace(/\/$/, '');
if (googleBase && !/^http:\/\/127\.0\.0\.1:\d+$/.test(googleBase)) {
  throw new Error('KINFOLIO_GOOGLE_BASE_URL is only for tests: it must be http://127.0.0.1:<port>');
}

/** KINFOLIO_RATES_URL, for the test build too: the fake rate service (tests/support/fake-rates-server.ts). */
const ratesUrl = process.env.KINFOLIO_RATES_URL ?? '';
if (ratesUrl && !/^http:\/\/127\.0\.0\.1:\d+\//.test(ratesUrl)) {
  throw new Error('KINFOLIO_RATES_URL is only for tests here: it must be http://127.0.0.1:<port>/...');
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'local');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'js'), { recursive: true });

await build({
  entryPoints: [join(root, 'src/client/local.ts')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['chrome111', 'safari16', 'firefox115'],
  outfile: join(out, 'js', 'app.js'),
  legalComments: 'none',
  define: { __GOOGLE_BASE__: JSON.stringify(googleBase), __RATES_URL__: JSON.stringify(ratesUrl) },
  logLevel: 'warning',
});

copyFileSync(join(root, 'public', 'styles.css'), join(out, 'styles.css'));
// The HeirFolder logo and tab icon (public/brand).
mkdirSync(join(out, 'brand'), { recursive: true });
for (const name of readdirSync(join(root, 'public', 'brand'))) copyFileSync(join(root, 'public', 'brand', name), join(out, 'brand', name));

// The desktop page, pointed at the bundle. Paths are relative so it works from any folder (an
// Android app serves it from its own files). With no server to send security headers, the
// content security policy goes in the page itself. The only connections it allows are to Google
// Drive (uploading and fetching the encrypted vault), to Google's token service (taking back the
// permission on disconnect), to the exchange rate service (which only gets currency codes) and to the page's own blob: files (the iPhone app reads a download's
// file back to hand it to the share sheet: src/client/ios-files.ts).
const connect = `${googleBase || 'https://www.googleapis.com https://oauth2.googleapis.com'} ${new URL(ratesUrl || DEFAULT_RATES_URL).origin}`;
const csp = `default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src ${connect} blob:; object-src 'none'; base-uri 'none'; form-action 'none'`;
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')
  .replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
  .replace('href="/styles.css"', 'href="styles.css"')
  .replace('href="/brand/heirfolder-favicon.svg"', 'href="brand/heirfolder-favicon.svg"')
  .replace('src="/js/client/main.js"', 'src="js/app.js"');
if (!html.includes('src="js/app.js"') || !html.includes('href="styles.css"') || !html.includes('href="brand/heirfolder-favicon.svg"')) {
  throw new Error('public/index.html changed shape: update scripts/build-local.ts');
}
writeFileSync(join(out, 'index.html'), html);
console.log(`Serverless build written to ${out}${googleBase ? ` (TEST build: Google is ${googleBase})` : ''}`);
