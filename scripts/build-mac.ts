/**
 * Builds HeirFolder for Mac, as the disk image people download:
 *
 *   npm run build:mac      ->  dist/HeirFolder.app and dist/HeirFolder.dmg (on a Mac only)
 *
 * The app is mac/HeirFolder/main.swift (its window), the server bundled into one script, the web
 * page's files, and a copy of Node to run them. Everything is built for both kinds of Mac, Apple
 * silicon and Intel, so there's one download for everyone.
 *
 * It needs Xcode's command line tools and Python 3, for dmgbuild (https://dmgbuild.readthedocs.io),
 * which lays out the disk image's window.
 *
 * The app isn't signed by an Apple-registered developer, which needs a paid Apple account. It only
 * has an "ad hoc" signature: Apple silicon refuses to run anything without one. So the first time,
 * macOS asks people to allow it in System Settings (see README.md).
 *
 * The version comes from the release tag, as the Windows installer's does. KINFOLIO_GOOGLE_CLIENT
 * works as in scripts/build-exe.ts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { androidVersion } from './lib/android-release.js';
import { bundleServer } from './lib/bundle-server.js';
import { checksumFor, infoPlist, MIN_MACOS } from './lib/mac-app.js';

if (process.platform !== 'darwin') throw new Error('The Mac app can only be built on a Mac.');

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist');
const work = join(out, 'mac');
const app = join(out, 'HeirFolder.app');
const contents = join(app, 'Contents');
const server = join(contents, 'Resources', 'server');
const dmg = join(out, 'HeirFolder.dmg');
/** What Apple, Node and Swift each call the two kinds of Mac. */
const ARCHS = [{ node: 'arm64', swift: 'arm64' }, { node: 'x64', swift: 'x86_64' }];
const DMGBUILD = 'dmgbuild==2.0.0';

function run(command: string, args: string[]): void {
  console.log(`> ${[command, ...args].join(' ')}`);
  execFileSync(command, args, { stdio: 'inherit', cwd: root });
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

for (const path of [work, app, dmg]) rmSync(path, { recursive: true, force: true });
for (const dir of [work, server, join(contents, 'MacOS'), join(contents, 'Helpers')]) mkdirSync(dir, { recursive: true });

const { name: version } = androidVersion(process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME ?? '' : '');
writeFileSync(join(contents, 'Info.plist'), infoPlist(version));

// The icon, in every size macOS uses, made by Apple's own tools.
const iconset = join(work, 'heirfolder.iconset');
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const [scale, suffix] of [[1, ''], [2, '@2x']] as const) {
    execFileSync('sips', ['-z', String(size * scale), String(size * scale), join(root, 'build-assets', 'heirfolder-mac.png'),
      '--out', join(iconset, `icon_${size}x${size}${suffix}.png`)], { stdio: 'ignore' });
  }
}
run('iconutil', ['--convert', 'icns', iconset, '--output', join(contents, 'Resources', 'heirfolder.icns')]);

// The server and the page.
await bundleServer(join(server, 'heirfolder.cjs'));
statSync(join(root, 'public', 'js', 'client', 'main.js')); // "npm run build" makes it; build:mac does that first
cpSync(join(root, 'public'), join(server, 'public'), { recursive: true });

// Node, the same version as is running this, from nodejs.org.
const base = `https://nodejs.org/dist/${process.version}`;
const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
for (const { node } of ARCHS) {
  const name = `node-${process.version}-darwin-${node}`;
  const archive = await download(`${base}/${name}.tar.gz`);
  if (createHash('sha256').update(archive).digest('hex') !== checksumFor(sums, `${name}.tar.gz`)) throw new Error(`${name}.tar.gz doesn't match Node's checksum`);
  writeFileSync(join(work, `${name}.tar.gz`), archive);
  run('tar', ['-xzf', join(work, `${name}.tar.gz`), '-C', work, `${name}/bin/node`, `${name}/LICENSE`]);
}
const nodeDirs = ARCHS.map(({ node }) => join(work, `node-${process.version}-darwin-${node}`));
const helper = join(contents, 'Helpers', 'heirfolder-server');
run('lipo', ['-create', ...nodeDirs.map((dir) => join(dir, 'bin', 'node')), '-output', helper]);
cpSync(join(nodeDirs[0], 'LICENSE'), join(contents, 'Resources', 'Node-LICENSE.txt'));

// The window.
const windows = ARCHS.map(({ swift }) => {
  const output = join(work, `HeirFolder-${swift}`);
  run('xcrun', ['--sdk', 'macosx', 'swiftc', '-O', '-swift-version', '5', '-target', `${swift}-apple-macos${MIN_MACOS}`,
    join(root, 'mac', 'HeirFolder', 'main.swift'), '-o', output]);
  return output;
});
run('lipo', ['-create', ...windows, '-output', join(contents, 'MacOS', 'HeirFolder')]);

// Sign from the inside out: the app's signature covers the helper's.
run('codesign', ['--force', '--sign', '-', helper]);
run('codesign', ['--force', '--sign', '-', app]);
run('codesign', ['--verify', '--deep', '--strict', app]);

// The disk image: the app beside a link to the Applications folder, to drag it to.
const venv = join(work, 'venv');
run('python3', ['-m', 'venv', venv]);
run(join(venv, 'bin', 'pip'), ['install', '--quiet', '--disable-pip-version-check', DMGBUILD]);
run(join(venv, 'bin', 'dmgbuild'), ['-s', join(root, 'installer', 'mac', 'dmg-settings.py'), `-Dapp=${app}`,
  `-Dbackground=${join(root, 'installer', 'mac', 'background.png')}`, 'HeirFolder', dmg]);

console.log(`\nBuilt dist/HeirFolder.dmg, version ${version} (${(statSync(dmg).size / 1024 / 1024).toFixed(0)} MB).`);
