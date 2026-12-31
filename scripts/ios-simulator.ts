/**
 * iPhone simulator helpers for CI (macOS only: needs Xcode's `xcrun simctl`).
 *
 *   npx tsx scripts/ios-simulator.ts pick
 *   npx tsx scripts/ios-simulator.ts smoke <App.app> <screenshot.png>
 *
 * pick: prints the UDID of the iPhone simulator the tests use (for KINFOLIO_IOS_UDID). It isn't
 * started yet: building for it doesn't need that, and is much quicker without it.
 *
 * smoke: boots an iPhone simulator, installs the app, launches it with its console attached, and
 * checks that the web app loaded with no JavaScript errors and the app is still running after a
 * few seconds. Saves a screenshot of what it opened on.
 */
import { execFileSync, spawn } from 'node:child_process';
import { pickIphone, findConsoleProblems, type SimctlDevices } from './lib/ios-simulator.js';

const BUNDLE_ID = 'io.github.ameriscottesting.kinfolio';
// Generous: on CI's Intel Macs a simulator that has just started stays busy for minutes.
const LOAD_TIMEOUT_MS = 300_000;
const SETTLE_MS = 8_000;

function simctl(...args: string[]): string {
  return execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The iPhone simulator to use. */
function chooseIphone() {
  const devices = JSON.parse(simctl('list', 'devices', 'available', '--json')) as SimctlDevices;
  const device = pickIphone(devices);
  console.error(`Simulator: ${device.name} (${device.runtime}) ${device.udid}`);
  return device;
}

/**
 * Turn off the simulator's services that HeirFolder doesn't use and that keep CI's virtual Macs, with
 * four processors, too busy for the app: push notifications, which never stops retrying and logging,
 * and the analysis of the sample photos, which takes two processors for ten minutes or more.
 */
const UNUSED_SERVICES = ['com.apple.apsd', 'com.apple.mediaanalysisd', 'com.apple.photoanalysisd'];

function stopUnusedServices(udid: string): void {
  for (const service of UNUSED_SERVICES) {
    for (const action of ['disable', 'bootout']) {
      try {
        execFileSync('xcrun', ['simctl', 'spawn', udid, 'launchctl', action, `system/${service}`], { stdio: 'pipe' });
      } catch {
        // Only a saving: the tests can run without it. What's left is shown below.
      }
    }
  }
  const services = simctl('spawn', udid, 'launchctl', 'list').split('\n').map((line) => line.split('\t').pop());
  console.error(`Simulator services turned off, except: ${UNUSED_SERVICES.filter((s) => services.includes(s)).join(', ') || 'none'}`);
}

/** The same one, booted and ready. */
function bootIphone() {
  const device = chooseIphone();
  if (device.state !== 'Booted') simctl('boot', device.udid);
  simctl('bootstatus', device.udid, '-b');
  stopUnusedServices(device.udid);
  return device;
}

async function smoke(appPath: string, screenshot: string): Promise<void> {
  const device = bootIphone();
  simctl('install', device.udid, appPath);

  // --console-pty passes the app's own output (Capacitor's log, the web page's console) to us.
  const app = spawn('xcrun', ['simctl', 'launch', '--console-pty', '--terminate-running-process', device.udid, BUNDLE_ID], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  app.stdout.on('data', (chunk) => (output += chunk));
  app.stderr.on('data', (chunk) => (output += chunk));

  try {
    const started = Date.now();
    while (!output.includes('WebView loaded')) {
      if (app.exitCode !== null) throw new Error(`The app exited (code ${app.exitCode}) before the web app loaded`);
      if (Date.now() - started > LOAD_TIMEOUT_MS) throw new Error(`The web app did not load within ${LOAD_TIMEOUT_MS / 60_000} minutes`);
      await sleep(500);
    }
    await sleep(SETTLE_MS);

    const running = simctl('spawn', device.udid, 'launchctl', 'list').includes(`UIKitApplication:${BUNDLE_ID}`);
    simctl('io', device.udid, 'screenshot', screenshot);
    console.log(`Screenshot saved to ${screenshot}`);
    if (!running) throw new Error('The app is no longer running');

    const problems = findConsoleProblems(output);
    if (problems.length) throw new Error(`The app logged errors:\n${problems.join('\n')}`);
    console.log('The app launched, loaded HeirFolder and is still running.');
  } finally {
    console.log('--- App console ---\n' + output.trim() + '\n-------------------');
    app.kill();
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'pick' && args.length === 0) {
  console.log(chooseIphone().udid);
} else if (command === 'smoke' && args.length === 2) {
  smoke(args[0], args[1]).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
} else {
  console.error('Usage: npx tsx scripts/ios-simulator.ts pick | smoke <App.app> <screenshot.png>');
  process.exit(2);
}
