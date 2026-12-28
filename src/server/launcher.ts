import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getAsset, isSea } from 'node:sea';
import { findBrowser, openAppWindow, showMessage, windowClosed, windowProfileDir } from './app-window.js';
import type { GoogleClient } from './google-auth.js';
import { LEGACY_VAULT_FILE, REGISTRY_FILE } from './profiles.js';
import { embeddedFiles } from './static-files.js';
import { startServer, StartError, type StartedServer } from './start.js';

/**
 * The entry point of the single-file Windows app (HeirFolder.exe, built by scripts/build-exe.ts).
 * The Mac app runs it too, as the server behind its own window (mac/HeirFolder/main.swift).
 *
 * Double-click it and it:
 *  1. keeps its data in the person's Windows user folder (%APPDATA%\HeirFolder), away from the program,
 *     so updating or uninstalling never touches it. A copy from before there was an installer, with
 *     its data in a "data" folder next to the .exe, keeps using that folder,
 *  2. starts HeirFolder on http://localhost:4310, or finds the copy that's already running,
 *  3. on Windows, opens that page in its own window (see app-window.ts), with no terminal, and stops
 *     when the window is closed. Elsewhere it opens the default browser and runs until the terminal
 *     is closed. With no profiles yet, the page asks you to create your profile and vault (the
 *     launch screen's first-run form).
 */

export const DEFAULT_PORT = 4310;

/**
 * The Google client for Drive sync, put in by scripts/build-exe.ts when it's given one. Undefined
 * from source and in a build without it: then google-client.json in the data folder is needed.
 */
declare const BUILT_IN_GOOGLE_CLIENT: GoogleClient | null | undefined;
const builtInGoogleClient = typeof BUILT_IN_GOOGLE_CLIENT === 'undefined' ? null : BUILT_IN_GOOGLE_CLIENT;

/**
 * The data folder: KINFOLIO_DATA_DIR if set, or "data" in the current folder from source. The .exe
 * uses "data" next to it if there are already profiles there, and otherwise HeirFolder's folder in
 * the person's application data (APPDATA is only set on Windows; elsewhere it's always next to it).
 */
export function dataDirFor(env: NodeJS.ProcessEnv, packaged: boolean, execPath: string, exists: (path: string) => boolean = existsSync): string {
  if (env.KINFOLIO_DATA_DIR) return resolve(env.KINFOLIO_DATA_DIR);
  if (!packaged) return resolve('data');
  const beside = join(dirname(execPath), 'data');
  const inUse = [REGISTRY_FILE, LEGACY_VAULT_FILE].some((name) => exists(join(beside, name)));
  return inUse || !env.APPDATA ? beside : join(env.APPDATA, 'HeirFolder');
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

/** A failure the person has to know about: a message box on Windows, where there's no terminal. */
async function reportProblem(message: string): Promise<void> {
  console.error(message);
  if (process.platform === 'win32') await showMessage(message, 'error');
  else await waitForEnter();
}

/** Open HeirFolder's window, or null if there's no Edge or Chrome to show it. */
function openWindow(env: NodeJS.ProcessEnv, url: string, port: number) {
  const browser = findBrowser(env);
  const profileDir = windowProfileDir(env, port);
  if (!browser || !profileDir) return null;
  try {
    return openAppWindow(browser, url, profileDir);
  } catch (err) {
    console.error(`HeirFolder's window could not open: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Windows: show HeirFolder in its own window, and return once it has been closed and any change
 * still waiting has reached Google Drive.
 */
async function runInWindow(env: NodeJS.ProcessEnv, url: string, port: number, { sync }: StartedServer): Promise<void> {
  const window = openWindow(env, url, port);
  if (window) {
    let result = await windowClosed(window);
    while (result === 'closed') {
      await atMost(15_000, sync.flush());
      // Opened again in the meantime: that window is using this HeirFolder, so carry on.
      if (!window.inUse()) return;
      result = await windowClosed(window);
    }
  }
  // No window of our own: use the default browser. The message box is then the way to stop HeirFolder.
  openBrowser(url);
  const shown = await showMessage('HeirFolder is open in your web browser.\n\nKeep this message open while you use it. Choose OK to close HeirFolder.', 'info', env);
  // If even that can't be shown, stay running rather than stop while the page is being used.
  if (!shown) await new Promise(() => undefined);
  await atMost(15_000, sync.flush());
}

async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  await Promise.race([work.catch(() => undefined), new Promise((done) => setTimeout(done, ms))]);
}

/** Let requests that are being answered finish, so a save is never cut short. */
async function stop({ server }: StartedServer): Promise<void> {
  const closed = new Promise((done) => server.close(done));
  server.closeIdleConnections();
  await atMost(5_000, closed);
}

/**
 * The Mac app holds this program's standard input open for as long as it's running. When that ends,
 * because the app was quit or crashed, finish as the Windows window does: send any change still
 * waiting to Google Drive, answer what's been asked, and stop.
 */
async function runUntilInputEnds(started: StartedServer): Promise<void> {
  await new Promise<void>((ended) => {
    process.stdin.once('end', ended).once('error', () => ended()).resume();
  });
  await atMost(15_000, started.sync.flush());
  await stop(started);
}

async function main(): Promise<void> {
  const env = process.env;
  const packaged = isSea();
  const windows = process.platform === 'win32';
  let url = '';
  let port = DEFAULT_PORT;
  const openPage = env.KINFOLIO_NO_BROWSER !== '1';

  console.log('HeirFolder');
  console.log('========');
  try {
    port = portFor(env);
    url = `http://localhost:${port}`;
    const dataDir = dataDirFor(env, packaged, process.execPath);
    // From source (KINFOLIO_LAUNCHER=1) the page comes from public/; in the .exe it's embedded.
    const publicDir = packaged ? embeddedFiles(getAsset) : resolve('public');
    const started = await startServer({ port, dataDir, publicDir, env, googleClient: builtInGoogleClient });
    const count = (await started.profiles.list()).length;
    console.log(`Running at ${url}`);
    console.log(`Your data is kept in ${dataDir}`);
    console.log(count ? `${count} ${count === 1 ? 'profile' : 'profiles'} found.` : 'No profiles yet: the page will ask you to create yours.');
    if (openPage && windows) {
      await runInWindow(env, url, port, started);
      await stop(started);
      process.exit(0);
    }
    if (env.KINFOLIO_STOP_WITH_INPUT === '1') {
      await runUntilInputEnds(started);
      process.exit(0);
    }
    console.log('\nKeep this window open while you use HeirFolder. Close it to stop HeirFolder.');
    if (openPage) openBrowser(url);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      if (await alreadyRunning(url)) {
        console.log(`HeirFolder is already running at ${url}. Opening it.`);
        // The window joins the one that's already open, and the HeirFolder that's running watches both.
        if (openPage && !(windows && openWindow(env, url, port))) openBrowser(url);
        return;
      }
      await reportProblem(`Port ${port} is being used by another program. Close it, or set PORT to another number and start HeirFolder again.`);
    } else {
      await reportProblem(err instanceof StartError ? err.message : `HeirFolder could not start: ${(err as Error).message}`);
    }
    process.exit(1);
  }
}

// Only run when started as a program, not when a unit test imports the helpers above.
if (isSea() || process.env.KINFOLIO_LAUNCHER === '1') void main();
