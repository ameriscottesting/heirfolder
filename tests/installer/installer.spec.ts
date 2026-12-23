import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildEmptyVault } from '../../src/core/empty-vault';
import { ProfileRegistry } from '../../src/server/profiles';
import { buildProfile } from '../data/factories';

/**
 * HeirFolder-Setup.exe as someone who downloads it meets it: run one file, choose Install, and
 * HeirFolder is on the desktop. Everything is real: the installer, the shortcuts, the installed
 * app and the uninstaller. The tests run in order, each carrying on from the last.
 */
test.skip(process.platform !== 'win32' || !process.env.CI, 'Installs HeirFolder for real: only on a throwaway Windows computer in CI');
test.describe.configure({ mode: 'serial', timeout: 180_000 });

const PORT = 4396;
const URL = `http://localhost:${PORT}`;
const env = { ...process.env, PORT: String(PORT), KINFOLIO_RATES_URL: 'off' };

/** A downloads folder where an earlier HeirFolder.exe was used, so its data folder is there too. */
const DOWNLOADS = resolve('.tmp/downloads');
const OLD_DATA = join(DOWNLOADS, 'data');
const SETUP = join(DOWNLOADS, 'HeirFolder-Setup.exe');
const APP_DIR = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'HeirFolder');
const APP = join(APP_DIR, 'HeirFolder.exe');
const DATA = join(process.env.APPDATA ?? '', 'HeirFolder');
const WINDOW_FILES = join(process.env.LOCALAPPDATA ?? '', 'HeirFolder');

const sam = buildProfile({ name: 'Sam Rivera' });

function powershell(script: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8' }).trim();
}
const shortcut = (folder: 'Desktop' | 'Programs') => join(powershell(`[Environment]::GetFolderPath('${folder}')`), 'HeirFolder.lnk');
const targetOf = (lnk: string) => powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}').TargetPath`);
const answers = () => fetch(`${URL}/api/health`).then((r) => r.ok, () => false);
const profileNames = async () => ((await (await fetch(`${URL}/api/profiles`)).json()) as { name: string }[]).map((p) => p.name);
const contents = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), 'utf8')]));

/** Close HeirFolder's window, as its X button does, until HeirFolder has stopped. */
async function closeHeirFolder(): Promise<void> {
  await expect.poll(() => powershell(`Get-Process msedge -ErrorAction SilentlyContinue | Where-Object MainWindowTitle -like '*HeirFolder*' | ForEach-Object { [void]$_.CloseMainWindow() }
@(Get-Process HeirFolder -ErrorAction SilentlyContinue).Count`), { timeout: 60_000, intervals: [1_000] }).toBe('0');
}

/**
 * Press a button of the installer's window by its label, once it's there and enabled. The installer
 * draws its buttons its own way, so they take Windows' "click" message rather than UI Automation's.
 */
async function press(label: string): Promise<void> {
  await expect.poll(() => powershell(`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Name Win -Namespace Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);'
$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.TreeScope]
$window = $A::RootElement.FindAll($T::Children, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -like 'Setup*HeirFolder*' } | Select-Object -First 1
if (-not $window) { 'no window'; exit }
$button = $window.FindAll($T::Descendants, (New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '${label}'))) | Where-Object { $_.Current.ClassName -like '*Button*' -and $_.Current.IsEnabled } | Select-Object -First 1
if (-not $button) { 'no button'; exit }
$BM_CLICK = 0xF5
if ([Native.Win]::PostMessage([IntPtr]$button.Current.NativeWindowHandle, $BM_CLICK, [IntPtr]::Zero, [IntPtr]::Zero)) { 'pressed' } else { 'refused' }`), { timeout: 60_000, message: `the installer's "${label}" button` }).toBe('pressed');
}

async function photographScreen(name: string): Promise<void> {
  const path = test.info().outputPath(name);
  mkdirSync(test.info().outputDir, { recursive: true });
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$i.Save('${path}')`);
  powershell(`Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Image]::FromFile('${path}'); $i.Save('${path}.jpg',[System.Drawing.Imaging.ImageFormat]::Jpeg); $i.Dispose()`); // TEMPORARY
  console.log(`PICTURE ${name} ${readFileSync(`${path}.jpg`).toString('base64')} END`); // TEMPORARY
  await test.info().attach(name, { path, contentType: 'image/png' });
}

/** Run it with no windows, as a later update might. Returns its exit code. */
function installQuietly(): number {
  try {
    execFileSync(SETUP, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], { env, timeout: 120_000 });
    return 0;
  } catch (err) {
    return (err as { status: number | null }).status ?? -1;
  }
}

test.beforeAll(async () => {
  for (const dir of [APP_DIR, DATA]) {
    if (existsSync(dir)) throw new Error(`${dir} already exists: these tests need a computer without HeirFolder.`);
  }
  rmSync(DOWNLOADS, { recursive: true, force: true });
  mkdirSync(DOWNLOADS, { recursive: true });
  copyFileSync(resolve('dist/HeirFolder-Setup.exe'), SETUP);
  await new ProfileRegistry(OLD_DATA).create(sam, buildEmptyVault(sam.name));
  writeFileSync(join(OLD_DATA, 'sync.json'), '{"profiles":{}}');
  // Not HeirFolder's: a folder called "data" in Downloads can hold anything.
  writeFileSync(join(OLD_DATA, 'holiday.json'), '{}');
});

test('run it, choose Install, and HeirFolder opens with the profiles from before @smoke', async () => {
  const before = contents(OLD_DATA);
  spawn(SETUP, [], { env, stdio: 'ignore', detached: true }).unref();
  await expect.poll(() => powershell('Get-Process | Where-Object MainWindowTitle -like "Setup*HeirFolder*" | ForEach-Object MainWindowTitle'), { timeout: 60_000 }).toContain('HeirFolder');
  await photographScreen('install.png');
  await press('Install');
  await expect.poll(() => existsSync(shortcut('Desktop')), { timeout: 60_000 }).toBe(true);
  await photographScreen('installed.png');
  await press('Finish');

  // "Open HeirFolder now" is ticked, so finishing opens it.
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
  expect(await profileNames()).toEqual([sam.name]);

  const { 'holiday.json': _, ...ours } = before;
  expect(contents(DATA)).toEqual(ours);
  expect(contents(OLD_DATA), 'the originals are untouched').toEqual(before);
  await closeHeirFolder();
});

test('HeirFolder is on the desktop and in the Start menu, and the desktop icon opens it', async () => {
  for (const folder of ['Desktop', 'Programs'] as const) {
    expect(targetOf(shortcut(folder)).toLowerCase(), folder).toBe(APP.toLowerCase());
  }
  powershell(`Start-Process '${shortcut('Desktop')}'`);
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
  expect(await profileNames()).toEqual([sam.name]);
  await photographScreen('opened.png');
});

test('an update waits for HeirFolder to be closed', async () => {
  expect(await answers()).toBe(true);
  expect(installQuietly()).not.toBe(0);
  expect(await answers(), 'HeirFolder is still running').toBe(true);
  await closeHeirFolder();
});

test('an update keeps the installed profiles, even with older ones beside the installer', async () => {
  const current = '{"profiles":{},"newer":true}';
  writeFileSync(join(DATA, 'sync.json'), current);
  const before = contents(DATA);
  expect(installQuietly()).toBe(0);
  expect(contents(DATA)).toEqual(before);
});

test('Google Drive sign-in works with nothing to set up', async ({ request }) => {
  test.skip(!process.env.KINFOLIO_GOOGLE_CLIENT, 'This build was made without the KINFOLIO_GOOGLE_CLIENT secret');
  expect(existsSync(join(DATA, 'google-client.json'))).toBe(false);
  powershell(`Start-Process '${shortcut('Desktop')}'`);
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
  const [{ id: profileId }] = await (await request.get(`${URL}/api/profiles`)).json();
  expect((await request.post(`${URL}/api/session`, { data: { profileId, passphrase: sam.ownerPassphrase } })).ok()).toBe(true);
  const { url } = await (await request.post(`${URL}/api/sync/connect`, { data: {} })).json();
  expect(url).toMatch(/^https:\/\/accounts\.google\.com\/.*client_id=[^&]+\.apps\.googleusercontent\.com/);
  await closeHeirFolder();
});

test('uninstalling removes HeirFolder and keeps the profiles', async () => {
  const before = contents(DATA);
  const icons = [shortcut('Desktop'), shortcut('Programs')];
  // The entry in Windows' list of installed apps.
  const uninstaller = powershell(`(Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall | Get-ItemProperty | Where-Object DisplayName -eq 'HeirFolder').UninstallString`).replaceAll('"', '');
  expect(uninstaller.toLowerCase()).toContain(APP_DIR.toLowerCase());
  execFileSync(uninstaller, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'], { env });
  // The uninstaller finishes from a copy of itself, so its files go a moment later.
  await expect.poll(() => [APP_DIR, WINDOW_FILES, ...icons].filter((path) => existsSync(path)), { timeout: 60_000 }).toEqual([]);
  expect(contents(DATA)).toEqual(before);
});
