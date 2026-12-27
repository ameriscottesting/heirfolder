import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildProfile } from '../data/factories';
import { startFakeGoogle } from '../support/fake-google-server';
import { chooseMenu, press, pressKey, refuseLocalNetwork, script, sheets, textOf, type, windowTitles } from './mac-window';

/**
 * HeirFolder.dmg as someone who downloads it meets it: open it, drag HeirFolder to Applications, and
 * use it. Everything is real: the disk image, the installed app, its window and macOS's own panels.
 * The tests run in order, each carrying on from the last.
 */
test.skip(process.platform !== 'darwin' || !process.env.CI, 'Installs HeirFolder for real: only on a throwaway Mac in CI');
// Not "serial": after a failure the rest still run, because a Mac to run them on is hard to come by.
test.describe.configure({ timeout: 600_000 });

const PORT = 4396;
const URL = `http://localhost:${PORT}`;
const VOLUME = '/Volumes/HeirFolder';
const APP = '/Applications/HeirFolder.app';
const PROGRAM = `${APP}/Contents/MacOS/HeirFolder`;
const SERVER = `${APP}/Contents/Helpers/heirfolder-server`;
const DATA = join(homedir(), 'Library/Application Support/HeirFolder');
// Fixed passphrases: after a failure, Playwright starts afresh and has to open the same profile.
const sam = buildProfile({ name: 'Sam Rivera', ownerPassphrase: 'sam owner passphrase', familyPassphrase: 'sam family passphrase' });

const run = (command: string, ...args: string[]) => execFileSync(command, args, { encoding: 'utf8', timeout: 60_000 }).trim();
const running = (path: string) => {
  try {
    return run('pgrep', '-f', path).split('\n').map(Number);
  } catch {
    return [];
  }
};
const answers = () => fetch(`${URL}/api/health`).then((r) => r.ok, () => false);
const profileNames = async () => ((await (await fetch(`${URL}/api/profiles`)).json()) as { name: string }[]).map((p) => p.name);
const screenText = () => textOf('HeirFolder');

/** Open it as Finder does, with a port of its own and nothing fetched from the internet. */
function open(env: Record<string, string> = {}): void {
  const settings = { PORT: String(PORT), KINFOLIO_RATES_URL: 'off', ...env };
  run('open', ...Object.entries(settings).flatMap(([k, v]) => ['--env', `${k}=${v}`]), APP);
}
async function openAndWait(env?: Record<string, string>): Promise<void> {
  open(env);
  await expect.poll(answers, { timeout: 60_000 }).toBe(true);
  await expect.poll(() => windowTitles('HeirFolder'), { timeout: 30_000 }).toBe('HeirFolder');
}
/** macOS asks once, some time after printing. Its question gives HeirFolder's reason, and refusing it changes nothing else. */
function answerMacOS(): void {
  const question = refuseLocalNetwork();
  if (question) expect(question).toContain('only to find printers');
}
/** Wait for something macOS shows. Its icon service, which panels wait for, is very slow on GitHub's Macs. */
async function waitForPanel(shows: () => unknown, expected: unknown): Promise<void> {
  await expect.poll(() => {
    answerMacOS();
    return shows();
  }, { timeout: 400_000 }).toEqual(expected);
}
async function stopped(): Promise<void> {
  await expect.poll(() => [...running(PROGRAM), ...running(SERVER)], { timeout: 40_000 }).toEqual([]);
  expect(await answers()).toBe(false);
}
async function quit(): Promise<void> {
  chooseMenu('HeirFolder', 'HeirFolder', 'Quit HeirFolder');
  await stopped();
}
async function photographScreen(name: string): Promise<void> {
  const path = test.info().outputPath(name);
  mkdirSync(test.info().outputDir, { recursive: true });
  run('screencapture', '-x', path);
  await test.info().attach(name, { path, contentType: 'image/png' });
  // TEMPORARY: a small copy in the log, while these tests are being written.
  run('sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', '45', '-Z', '1000', path, '--out', '/tmp/shot.jpg');
  console.log(`PICTURE ${name} ${run('base64', '-i', '/tmp/shot.jpg')}`);
}
/** Copy the app from the disk image to Applications, as dragging it there does. */
function install(): void {
  run('hdiutil', 'attach', '-nobrowse', '-readonly', resolve('dist/HeirFolder.dmg'));
  try {
    rmSync(APP, { recursive: true, force: true });
    run('ditto', `${VOLUME}/HeirFolder.app`, APP);
  } finally {
    run('hdiutil', 'detach', '-force', VOLUME);
  }
}
async function signInThroughTheWindow(): Promise<void> {
  await expect.poll(() => press('HeirFolder', sam.name), { timeout: 60_000 }).toBe('pressed');
  await expect.poll(() => type('HeirFolder', 'passphrase', 0, sam.ownerPassphrase), { timeout: 30_000 }).toBe('typed');
  pressKey('return');
  await expect.poll(screenText, { timeout: 30_000 }).toContain('Overview');
}

test.beforeAll(({}, info) => {
  if (info.workerIndex > 0) return; // carrying on after a failure
  for (const path of [APP, DATA]) {
    if (existsSync(path)) throw new Error(`${path} already exists: these tests need a Mac without HeirFolder.`);
  }
});

test.afterEach(async ({}, info) => {
  // TEMPORARY: when macOS first asks about the local network, and why.
  const asked = textOf('UserNotificationCenter').includes('local networks');
  console.log(`After "${info.title}": local network question ${asked ? 'SHOWING' : 'not showing'}`);
  if (info.status === info.expectedStatus) return;
  const show = (what: string, read: () => string) => {
    try {
      console.log(`${what}:\n${read()}`);
    } catch (err) {
      console.log(`${what}: ${String(err)}`);
    }
  };
  await photographScreen('failed.png');
  show('On screen', screenText);
  show('Apps with windows', () => script('return events.processes.whose({ backgroundOnly: false }).name().join()'));
  show('Log', () => run('cat', join(homedir(), 'Library/Logs/HeirFolder.log')));
  // What the app is doing, in case it's stuck.
  for (const pid of running(PROGRAM)) show('Main thread', () => run('sample', String(pid), '1').split('\n').slice(0, 70).join('\n'));
  // TEMPORARY: what macOS says about it.
  const logOf = (predicate: string) => run('sh', '-c', `log show --last 5m --style compact --predicate '${predicate}' 2>/dev/null | tail -40 | cut -c1-330`);
  show('App log', () => logOf('process == "HeirFolder" AND (messageType == error OR messageType == fault OR subsystem CONTAINS "uthentication" OR subsystem CONTAINS "SafariServices")'));
  show('Sign-in log', () => logOf('(process CONTAINS "SafariLaunchAgent" OR process == "Safari" OR process == "AuthenticationServicesAgent") AND messageType != info AND messageType != debug'));
  show('Processes', () => run('sh', '-c', 'ps axo pid,etime,comm | grep -iE "safari|authentic|HeirFolder|heirfolder" | grep -v grep'));
  // The next test starts afresh.
  for (const pid of running(PROGRAM)) process.kill(pid, 'SIGKILL');
});

test('the disk image holds the app and a link to Applications', async () => {
  run('hdiutil', 'attach', '-readonly', resolve('dist/HeirFolder.dmg'));
  try {
    expect(readdirSync(VOLUME).filter((name) => !name.startsWith('.')).sort()).toEqual(['Applications', 'HeirFolder.app']);
    expect(run('readlink', `${VOLUME}/Applications`)).toBe('/Applications');
    run('open', VOLUME);
    await new Promise((done) => setTimeout(done, 3_000)); // for the picture only
    await photographScreen('disk-image.png');
  } finally {
    run('hdiutil', 'detach', '-force', VOLUME);
  }
});

test('the installed app is whole, and made for Apple silicon and Intel', () => {
  install();
  // A broken signature is what makes macOS call a downloaded app "damaged", with no way to open it.
  run('codesign', '--verify', '--deep', '--strict', APP);
  for (const program of [PROGRAM, SERVER]) {
    expect(run('lipo', '-archs', program).split(' ').sort(), program).toEqual(['arm64', 'x86_64']);
  }
});

test('opens in its own window, and a first profile can be made in it @smoke', async () => {
  await openAndWait();
  await expect.poll(screenText, { timeout: 60_000 }).toContain('Create your profile');
  await photographScreen('first-open.png');
  expect(type('HeirFolder', 'text', 0, sam.name)).toBe('typed');
  expect(type('HeirFolder', 'passphrase', 0, sam.ownerPassphrase)).toBe('typed');
  expect(type('HeirFolder', 'passphrase', 1, sam.familyPassphrase)).toBe('typed');
  pressKey('return');
  await expect.poll(profileNames, { timeout: 30_000 }).toEqual([sam.name]);
  await expect.poll(screenText, { timeout: 30_000 }).toContain('Overview');
  await photographScreen('window.png');
  expect(readdirSync(DATA).sort()).toEqual(['profiles.json', 'sam-rivera.kinfolio.json']);
});

test('opening it again shows the same window, not a second HeirFolder', async () => {
  const before = running(PROGRAM);
  expect(before).toHaveLength(1);
  open();
  await new Promise((done) => setTimeout(done, 2_000));
  expect(running(PROGRAM)).toEqual(before);
});

test('File > Print opens the Mac’s print panel', async () => {
  expect(sheets('HeirFolder')).toBe(0);
  chooseMenu('HeirFolder', 'File', 'Print…');
  await expect.poll(() => sheets('HeirFolder'), { timeout: 30_000 }).toBe(1);
  await photographScreen('print.png');
  pressKey('escape');
  await expect.poll(() => sheets('HeirFolder'), { timeout: 30_000 }).toBe(0);
  // TEMPORARY: is it the print panel that looks around the network?
  console.log('NETWORK', run('sh', '-c', `log show --last 20s --style compact --predicate '(process == "mDNSResponder" OR process == "nehelper" OR process == "UserNotificationCenter" OR process == "HeirFolder" AND subsystem CONTAINS "mdns") AND NOT eventMessage CONTAINS "getaddrinfo"' 2>/dev/null | tail -45 | cut -c1-280`));
});

test('closing the window stops HeirFolder', async () => {
  chooseMenu('HeirFolder', 'File', 'Close Window');
  await stopped();
});

test('next time the profile is there, and its passphrase opens it', async () => {
  await openAndWait();
  await signInThroughTheWindow();
});

test('a downloaded file is saved where the person chooses', async () => {
  if (!(await answers())) {
    await openAndWait();
    await signInThroughTheWindow();
  }
  const folders = ['Documents', 'Downloads', 'Desktop'].map((name) => join(homedir(), name)).filter((f) => existsSync(f));
  const saved = () => folders.flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith('.csv')).map((name) => join(folder, name)));
  const before = saved();
  for (const link of ['Assets & debts', 'Import from spreadsheet']) {
    await expect.poll(() => press('HeirFolder', link), { timeout: 30_000 }).toBe('pressed');
  }
  await expect.poll(() => press('HeirFolder', 'Download the template (CSV)'), { timeout: 30_000 }).toBe('pressed');
  const asked = Date.now();
  await waitForPanel(() => sheets('HeirFolder'), 1);
  console.log(`SAVE panel after ${Date.now() - asked} ms`); // TEMPORARY
  await photographScreen('save.png');
  await expect.poll(() => (sheets('HeirFolder') ? press('HeirFolder', 'Save') : 'saved'), { timeout: 60_000 }).toBe('saved');
  await expect.poll(() => saved().length, { timeout: 30_000 }).toBe(before.length + 1);
  const file = saved().find((path) => !before.includes(path))!;
  expect(run('cat', file)).toContain('Name');
  rmSync(file);
});

test('if the app is killed, its server stops too', async () => {
  if (!(await answers())) await openAndWait();
  run('kill', '-9', ...running(PROGRAM).map(String));
  await stopped();
});

test('says what’s wrong when another program is using its port', async () => {
  const other = createServer((_, res) => res.writeHead(404).end());
  await new Promise<void>((ready) => other.listen(PORT, '127.0.0.1', ready));
  try {
    open();
    await expect.poll(screenText, { timeout: 60_000 }).toContain(`Port ${PORT} is being used by another program`);
    await photographScreen('port-taken.png');
    answerMacOS();
    expect(press('HeirFolder', 'OK')).toBe('pressed');
    await expect.poll(() => running(PROGRAM), { timeout: 30_000 }).toEqual([]);
  } finally {
    other.close();
  }
});

test('the release’s own Google sign-in is built in', async ({ request }) => {
  test.skip(!process.env.KINFOLIO_GOOGLE_CLIENT, 'This build was made without the KINFOLIO_GOOGLE_CLIENT secret');
  await openAndWait();
  const [{ id: profileId }] = await (await request.get(`${URL}/api/profiles`)).json();
  expect((await request.post(`${URL}/api/session`, { data: { profileId, passphrase: sam.ownerPassphrase } })).ok()).toBe(true);
  const { url } = await (await request.post(`${URL}/api/sync/connect`, { data: {} })).json();
  expect(url).toMatch(/^https:\/\/accounts\.google\.com\/.*client_id=[^&]+\.apps\.googleusercontent\.com/);
  await quit();
});

test('Google’s sign-in opens in the browser and comes back to the window', async () => {
  const google = await startFakeGoogle(0);
  try {
    await openAndWait({
      KINFOLIO_GOOGLE_BASE_URL: google.url,
      KINFOLIO_GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',
    });
    await signInThroughTheWindow();
    await expect.poll(() => press('HeirFolder', 'Settings'), { timeout: 30_000 }).toBe('pressed');
    await expect.poll(() => press('HeirFolder', 'Connect Google Drive'), { timeout: 30_000 }).toBe('pressed');
    await waitForPanel(() => screenText().includes('Disconnect Google Drive'), true);
    await photographScreen('google-connected.png');
    await quit();
  } finally {
    await google.close();
  }
});

test('an update keeps the profiles, and so does deleting the app', async () => {
  const before = readdirSync(DATA).sort();
  install();
  await openAndWait();
  expect(await profileNames()).toEqual([sam.name]);
  await quit();
  rmSync(APP, { recursive: true });
  expect(readdirSync(DATA).sort()).toEqual(before);
});

test('downloaded from the web, macOS asks first, as the instructions say', async () => {
  install();
  // What a browser adds to a downloaded file. Until Apple has checked the app, macOS then asks.
  run('xattr', '-r', '-w', 'com.apple.quarantine', `0083;${Math.floor(Date.now() / 1000).toString(16)};Safari;`, APP);
  console.log(run('sh', '-c', 'sw_vers; spctl --status 2>&1; spctl --assess --verbose=4 /Applications/HeirFolder.app 2>&1; true'));
  // Not waited for: `open` doesn't return until macOS's question is answered.
  spawn('open', [APP], { stdio: 'inherit', detached: true }).unref();
  await expect.poll(() => textOf('CoreServicesUIAgent'), { timeout: 30_000 }).toContain('HeirFolder');
  const said = textOf('CoreServicesUIAgent');
  console.log(said);
  await photographScreen('first-open-downloaded.png');
  expect(said).not.toContain('damaged');
  expect(await answers()).toBe(false);
});
