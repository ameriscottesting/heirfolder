/**
 * Builds Kinfolio's serverless web app into dist/local/: the same screens as the desktop app, with
 * the API, encryption and storage running in the page (see src/client/local-setup.ts). This folder
 * is what the Android app will ship.
 *
 *   npm run build:local
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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
  logLevel: 'warning',
});

copyFileSync(join(root, 'public', 'styles.css'), join(out, 'styles.css'));

// The desktop page, pointed at the bundle. Paths are relative so it works from any folder (an
// Android app serves it from its own files). With no server to send security headers, the
// content security policy goes in the page itself, and it allows no connections at all.
const csp = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')
  .replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
  .replace('href="/styles.css"', 'href="styles.css"')
  .replace('src="/js/client/main.js"', 'src="js/app.js"');
if (!html.includes('src="js/app.js"') || !html.includes('href="styles.css"')) {
  throw new Error('public/index.html changed shape: update scripts/build-local.ts');
}
writeFileSync(join(out, 'index.html'), html);
console.log(`Serverless build written to ${out}`);
