import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { subsystemOf, WINDOWED } from '../../scripts/lib/windows-subsystem';
import { EXE_PATH } from './constants';

/**
 * HeirFolder.exe as someone double-clicks it: its own window, no terminal, and nothing left running
 * once the window is closed. It uses the real Edge that comes with Windows, driven from outside
 * through PowerShell, so there's no test hook in the app.
 */
test.skip(process.platform !== 'win32', 'The window is Windows only');
test.describe.configure({ mode: 'serial', timeout: 120_000 });

const PORT = 4398;
const HEALTH = `http://localhost:${PORT}/api/health`;
const WORK = resolve('.tmp/exe-window');
const LOCAL = join(WORK, 'local');
const env = { ...process.env, PORT: String(PORT), KINFOLIO_DATA_DIR: join(WORK, 'data'), KINFOLIO_RATES_URL: 'off', LOCALAPPDATA: LOCAL };

function powershell(script: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8' }).trim();
}
/** Start-Process launches it the way Explorer does: with no terminal or output attached. */
const doubleClick = () => Number(powershell(`(Start-Process -FilePath '${EXE_PATH}' -PassThru).Id`));
const isRunning = (pid: number) => powershell(`[bool](Get-Process -Id ${pid} -ErrorAction SilentlyContinue)`) === 'True';
const answers = () => fetch(HEALTH).then((r) => r.ok, () => false);
const titlesOf = (program: string) => powershell(`Get-Process | Where-Object ProcessName -eq ${program} | Where-Object MainWindowTitle | ForEach-Object MainWindowTitle`);
/** Ask the window to close, as its X button does. */
const closeWindow = (program: string) =>
  powershell(`Get-Process | Where-Object ProcessName -eq ${program} | Where-Object MainWindowTitle -like '*HeirFolder*' | ForEach-Object { [void]$_.CloseMainWindow() }`);

/** What's running and what it holds, printed when a test fails: there's no page to look at. */
function describeWindow(): string {
  return powershell(`Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object CommandLine -like '*exe-window*' | Sort-Object CreationDate | ForEach-Object {
  "$($_.ProcessId) parent=$($_.ParentProcessId) window='$((Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).MainWindowTitle)' $($_.CommandLine)" }
"lockfile: $(Test-Path '${join(LOCAL, 'HeirFolder', `window-${PORT}`, 'lockfile')}')"`);
}

function photographScreen(name: string): string {
  const path = test.info().outputPath(name);
  mkdirSync(test.info().outputDir, { recursive: true });
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$i.Save('${path}')`);
  return path;
}

test.beforeEach(() => {
  rmSync(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  mkdirSync(LOCAL, { recursive: true });
});

test.afterEach(({}, info) => {
  if (info.status !== info.expectedStatus) { photographScreen('after.png'); console.log(describeWindow()); }
});

test('is a windowed program, so Windows opens no terminal for it', () => {
  expect(subsystemOf(readFileSync(EXE_PATH))).toBe(WINDOWED);
});

test('opens in its own window, and closing the window stops HeirFolder @smoke', async () => {
  const app = doubleClick();
  await expect.poll(answers, { timeout: 30_000 }).toBe(true);
  await expect.poll(() => titlesOf('msedge'), { timeout: 30_000 }).toContain('HeirFolder');
  await test.info().attach('window', { path: photographScreen('window.png'), contentType: 'image/png' });

  // Double-clicking again opens HeirFolder again, without starting a second one.
  const second = doubleClick();
  await expect.poll(() => isRunning(second), { timeout: 30_000 }).toBe(false);
  expect(isRunning(app)).toBe(true);

  await expect.poll(() => { closeWindow('msedge'); return isRunning(app); }, { timeout: 60_000, intervals: [1_000] }).toBe(false);
  expect(await answers()).toBe(false);
});

test('says so in a message box when another program is using its port', async () => {
  const other = createServer((_, res) => res.writeHead(404).end());
  await new Promise<void>((ready) => other.listen(PORT, '127.0.0.1', ready));
  try {
    const app = doubleClick();
    await expect.poll(() => titlesOf('powershell'), { timeout: 30_000 }).toContain('HeirFolder');
    await test.info().attach('message', { path: photographScreen('message.png'), contentType: 'image/png' });
    closeWindow('powershell');
    await expect.poll(() => isRunning(app), { timeout: 15_000 }).toBe(false);
  } finally {
    other.close();
  }
});
