import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * HeirFolder's own window on Windows: Microsoft Edge (part of Windows) or Chrome in "app mode",
 * which shows one page with no tabs or address bar.
 *
 * The window gets its own browser profile, apart from the person's everyday browsing. That's what
 * lets HeirFolder know when its window has been closed: with the everyday profile, a browser that's
 * already open would take over the window and there'd be nothing to wait for.
 */

/** Edge first, then Chrome, wherever their installers put them. */
export function browserCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r);
  return [['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['Google', 'Chrome', 'Application', 'chrome.exe']]
    .flatMap((app) => roots.map((root) => win32.join(root, ...app)));
}

export function findBrowser(env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): string | null {
  return browserCandidates(env).find(exists) ?? null;
}

/**
 * The window's browser profile. It's kept out of the data folder, so backups stay small, and there's
 * one per port, so two installs running side by side each watch their own window.
 */
export function windowProfileDir(env: NodeJS.ProcessEnv, port: number): string | null {
  return env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'HeirFolder', `window-${port}`) : null;
}

export function windowArgs(url: string, profileDir: string): string[] {
  return [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    // Stop when the window closes, rather than staying on in the background.
    '--disable-background-mode',
    // Nothing from this window goes to a Microsoft or Google browser account.
    '--disable-sync',
  ];
}

/** A window that has been opened. */
export interface AppWindow {
  /** Settles when the browser process that was started ends, with its exit code. */
  exited: Promise<number | null>;
  /** Is a browser using the window's profile, whichever process that is? */
  inUse(): boolean;
}

export function openAppWindow(browser: string, url: string, profileDir: string): AppWindow {
  mkdirSync(profileDir, { recursive: true });
  const child = spawn(browser, windowArgs(url, profileDir), { stdio: 'ignore', detached: true });
  child.unref();
  // Edge and Chrome hold this file while they use a profile. Windows removes it when they stop, even in a crash.
  const lock = win32.join(profileDir, 'lockfile');
  return { exited: exitOf(child), inUse: () => existsSync(lock) };
}

export function exitOf(child: ChildProcess): Promise<number | null> {
  return new Promise((done) => {
    child.on('exit', (code) => done(code));
    child.on('error', () => done(-1));
  });
}

/**
 * Wait until the window has been closed. The process that was started isn't always the one that
 * shows the window: if a window is already open it hands over to that one and ends straight away,
 * and Edge can restart itself. So after it ends, the profile must also be out of use, and an early
 * end is given time (`settleMs`) for another process to take over.
 *
 * Returns 'failed' if the browser never managed to show a window.
 */
export async function windowClosed(window: AppWindow, { settleMs = 10_000, pollMs = 250 } = {}): Promise<'closed' | 'failed'> {
  const settled = Date.now() + settleMs;
  let ended = false;
  let exitCode: number | null = null;
  void window.exited.then((code) => {
    ended = true;
    exitCode = code;
  });
  let seen = false;
  for (;;) {
    if (window.inUse()) seen = true;
    else if (ended && seen) return 'closed';
    else if (ended && Date.now() >= settled) return exitCode === 0 ? 'closed' : 'failed';
    await sleep(pollMs);
  }
}

/**
 * Show a message box, for when there's no window to say it in (the .exe has no terminal). Windows'
 * own scripting shows it, so nothing extra is needed. The text goes in a variable, never in the
 * command. Resolves when the person closes it: true if it was shown.
 */
export async function showMessage(text: string, icon: 'error' | 'info', env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const MB_ICON = { error: 0x10, info: 0x40 }[icon];
  const MB_SETFOREGROUND_TOPMOST = 0x10000 | 0x40000;
  const powershell = win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `[void](New-Object -ComObject WScript.Shell).Popup($env:HEIRFOLDER_MESSAGE, 0, 'HeirFolder', ${MB_ICON | MB_SETFOREGROUND_TOPMOST})`;
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
    env: { ...env, HEIRFOLDER_MESSAGE: text },
  });
  return (await exitOf(child)) === 0;
}
