import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { getAsset, isSea } from 'node:sea';
import { embeddedFiles } from './static-files.js';
import { startServer, StartError } from './start.js';

/**
 * The entry point of the single-file Windows app (HeirFolder.exe, built by scripts/build-exe.ts).
 *
 * Double-click it and it:
 *  1. keeps its data in a "data" folder next to the .exe (so the whole install is one folder you can back up),
 *  2. starts HeirFolder on http://localhost:4310, or finds the copy that's already running,
 *  3. opens that page in the default browser. With no profiles yet, the page asks you to create your
 *     profile and vault (the launch screen's first-run form).
 *
 * The console window stays open while HeirFolder runs. Closing it stops HeirFolder.
 */

export const DEFAULT_PORT = 4310;

/** The data folder: KINFOLIO_DATA_DIR if set, otherwise "data" next to the .exe (or in the current folder from source). */
export function dataDirFor(env: NodeJS.ProcessEnv, packaged: boolean, execPath: string): string {
  if (env.KINFOLIO_DATA_DIR) return resolve(env.KINFOLIO_DATA_DIR);
  return packaged ? join(dirname(execPath), 'data') : resolve('data');
}

export function portFor(env: NodeJS.ProcessEnv): number {
  const port = Number(env.PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new StartError(`PORT must be a number from 1 to 65535. Got: ${env.PORT}`);
  return port;
}

/** How to open a web page in the default browser on each system. */
export function openCommand(platform: NodeJS.Platform, url: string): [string, string[]] {
  // rundll32 opens the URL with the default browser without going through cmd's quoting rules.
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

function openBrowser(url: string): void {
  const [command, args] = openCommand(process.platform, url);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => console.log(`Open ${url} in your browser.`));
    child.unref();
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}

/** Is HeirFolder already answering on this port? (A second double-click should just open the page.) */
async function alreadyRunning(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_500) });
    return res.ok && (await res.json() as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

function waitForEnter(): Promise<void> {
  if (!process.stdin.isTTY) return Promise.resolve();
  console.log('\nPress Enter to close this window.');
  return new Promise((done) => process.stdin.once('data', () => done()));
}

async function main(): Promise<void> {
  const env = process.env;
  const packaged = isSea();
  const port = portFor(env);
  const url = `http://localhost:${port}`;
  const openPage = env.KINFOLIO_NO_BROWSER !== '1';
  const dataDir = dataDirFor(env, packaged, process.execPath);
  // From source (npm run start:launcher) the page comes from public/; in the .exe it's embedded.
  const publicDir = packaged ? embeddedFiles(getAsset) : resolve('public');

  console.log('HeirFolder');
  console.log('========');
  try {
    const { profiles } = await startServer({ port, dataDir, publicDir, env });
    const count = (await profiles.list()).length;
    console.log(`Running at ${url}`);
    console.log(`Your data is kept in ${dataDir}`);
    console.log(count ? `${count} ${count === 1 ? 'profile' : 'profiles'} found.` : 'No profiles yet: the page will ask you to create yours.');
    console.log('\nKeep this window open while you use HeirFolder. Close it to stop HeirFolder.');
    if (openPage) openBrowser(url);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      if (await alreadyRunning(url)) {
        console.log(`HeirFolder is already running at ${url}. Opening it.`);
        if (openPage) openBrowser(url);
        return;
      }
      console.error(`Port ${port} is being used by another program. Close it, or set PORT to another number and start HeirFolder again.`);
    } else {
      console.error(err instanceof StartError ? err.message : `HeirFolder could not start: ${(err as Error).message}`);
    }
    await waitForEnter();
    process.exit(1);
  }
}

// Only run when started as a program, not when a unit test imports the helpers above.
if (isSea() || process.env.KINFOLIO_LAUNCHER === '1') void main();
