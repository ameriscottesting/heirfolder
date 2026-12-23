/**
 * Builds HeirFolder as one executable file with Node's "single executable application" support:
 *
 *   npm run build:exe        ->  dist/HeirFolder.exe on Windows (dist/heirfolder elsewhere)
 *
 * Steps:
 *  1. Bundle the server (src/server/launcher.ts and everything it imports) into one CommonJS file
 *     with esbuild. Node's single executables run exactly one script, so it has to be one file.
 *  2. List the web page's files (public/, including the compiled client in public/js) as assets,
 *     so the .exe can serve them without a public folder next to it.
 *  3. Ask Node to turn the script and assets into a "preparation blob".
 *  4. Copy the node executable that's running this script, give it HeirFolder's icon and name on
 *     Windows (rcedit, build-assets/heirfolder.ico), and inject the blob with postject.
 *  5. On Windows, mark the .exe as a windowed program, so double-clicking it opens no terminal.
 *
 * Set KINFOLIO_GOOGLE_CLIENT to the text of Google's "Desktop app" client file (docs/GOOGLE-SETUP.md)
 * to build it in, so Google Drive sync needs no set-up. CI takes it from a repository secret.
 *
 * HeirFolder itself still has no runtime dependencies: esbuild and postject are only used here.
 * Run `npm run build` first (build:exe does) so public/js holds the current client code.
 * See https://nodejs.org/api/single-executable-applications.html
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import { parseGoogleClient, type GoogleClient } from '../src/server/google-auth.js';
import { useWindowsSubsystem } from './lib/windows-subsystem.js';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist');
const work = join(out, 'sea');
const isWindows = process.platform === 'win32';
const exe = join(out, isWindows ? 'HeirFolder.exe' : 'heirfolder');
// The fuse Node looks for to know a blob has been injected (from the Node docs).
const SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

function run(command: string, args: string[]): void {
  console.log(`> ${[command, ...args].join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit', cwd: root, shell: isWindows && command === 'npx' });
}

let googleClient: GoogleClient | null = null;
if (process.env.KINFOLIO_GOOGLE_CLIENT) {
  const parsed = parseGoogleClient(process.env.KINFOLIO_GOOGLE_CLIENT);
  if (typeof parsed === 'string') throw new Error(`KINFOLIO_GOOGLE_CLIENT: ${parsed}`);
  googleClient = parsed;
}
console.log(googleClient ? 'Google Drive sign-in is built in.' : 'No KINFOLIO_GOOGLE_CLIENT: Google Drive sync will need google-client.json in the data folder.');

rmSync(out, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// 1. One script.
const main = join(work, 'kinfolio.cjs');
await build({
  entryPoints: [join(root, 'src/server/launcher.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: main,
  // Read in src/server/launcher.ts.
  define: { BUILT_IN_GOOGLE_CLIENT: JSON.stringify(googleClient) },
  legalComments: 'none',
  logLevel: 'warning',
});

// 2. The web page's files, keyed by their path under public/ with forward slashes ("js/client/main.js").
const publicDir = join(root, 'public');
const pageFiles = filesUnder(publicDir);
if (!pageFiles.some((f) => f.endsWith(`${sep}main.js`))) {
  throw new Error('public/js is missing. Run "npm run build" first (npm run build:exe does this for you).');
}
const assets = Object.fromEntries(pageFiles.map((f) => [relative(publicDir, f).split(sep).join('/'), f]));
console.log(`Embedding ${pageFiles.length} page files.`);

// 3. The preparation blob.
const blob = join(work, 'kinfolio.blob');
const config = join(work, 'sea-config.json');
writeFileSync(config, JSON.stringify({ main, output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, assets }, null, 2));
run(process.execPath, ['--experimental-sea-config', config]);

// 4. A copy of node with the blob injected.
copyFileSync(process.execPath, exe);
chmodSync(exe, 0o755);
// On Windows, HeirFolder's own icon and name (Explorer, the taskbar, Properties) instead of Node's.
// Done before the blob goes in: rcedit rewrites the file's resources.
if (isWindows) {
  const { rcedit } = await import('rcedit');
  await rcedit(exe, {
    icon: join(root, 'build-assets', 'heirfolder.ico'),
    'version-string': { ProductName: 'HeirFolder', FileDescription: 'HeirFolder', OriginalFilename: 'HeirFolder.exe', InternalFilename: 'HeirFolder', CompanyName: 'HeirFolder' },
  });
}
if (process.platform === 'darwin') run('codesign', ['--remove-signature', exe]);
run('npx', ['postject', exe, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', SENTINEL,
  ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
if (process.platform === 'darwin') run('codesign', ['--sign', '-', exe]);

// 5. No terminal window.
if (isWindows) writeFileSync(exe, useWindowsSubsystem(readFileSync(exe)));

const mb = (statSync(exe).size / 1024 / 1024).toFixed(0);
console.log(`\nBuilt ${relative(root, exe)} (${mb} MB). Double-click it, or run it from a terminal.`);
