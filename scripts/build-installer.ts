/**
 * Builds HeirFolder's Windows installer from dist/HeirFolder.exe:
 *
 *   npm run build:exe && npm run build:installer      ->  dist/HeirFolder-Setup.exe
 *
 * What it does is in installer/heirfolder.iss. It needs Inno Setup 6 (https://jrsoftware.org/isinfo.php),
 * which GitHub's Windows runners come with. Set ISCC if its compiler isn't in the usual place.
 *
 * The version comes from the release tag in GITHUB_REF_NAME (v1.2.3), as the Android app's does.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { androidVersion } from './lib/android-release.js';

const root = resolve(import.meta.dirname, '..');
const env = process.env;

if (!existsSync(join(root, 'dist', 'HeirFolder.exe'))) {
  throw new Error('dist/HeirFolder.exe is missing. Run "npm run build:exe" on Windows first.');
}
const candidates = [
  env.ISCC,
  ...[env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')]
    .map((dir) => dir && join(dir, 'Inno Setup 6', 'ISCC.exe')),
];
const compiler = candidates.find((path) => path && existsSync(path));
if (!compiler) throw new Error('Inno Setup 6 was not found. Install it from https://jrsoftware.org/isdl.php, or set ISCC to its ISCC.exe.');

// A branch or pull request isn't a release tag, and gives 0.0.0-dev.
const { name: version } = androidVersion(env.GITHUB_REF_TYPE === 'tag' ? env.GITHUB_REF_NAME ?? '' : '');
execFileSync(compiler, ['/Qp', `/DAppVersion=${version}`, join(root, 'installer', 'heirfolder.iss')], { stdio: 'inherit' });

const mb = (statSync(join(root, 'dist', 'HeirFolder-Setup.exe')).size / 1024 / 1024).toFixed(0);
console.log(`\nBuilt dist/HeirFolder-Setup.exe, version ${version} (${mb} MB).`);
