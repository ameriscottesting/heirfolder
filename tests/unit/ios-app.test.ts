import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { findConsoleProblems, iosRuntimeVersion, pickIphone, type SimctlDevices } from '../../scripts/lib/ios-simulator';
import { downloadName, iosFilesBridge, useIosFiles } from '../../src/client/ios-files';

/** The simulator CI launches the iPhone app on, and what counts as a failed launch. */
describe('iPhone simulator choice', () => {
  const ios = (v: string) => `com.apple.CoreSimulator.SimRuntime.iOS-${v}`;
  const device = (name: string, udid: string, state = 'Shutdown') => ({ name, udid, state, isAvailable: true });

  test('reads iOS runtime versions and ignores other platforms', () => {
    assert.deepEqual(iosRuntimeVersion(ios('27-2')), [27, 2]);
    assert.deepEqual(iosRuntimeVersion(ios('26')), [26]);
    assert.equal(iosRuntimeVersion('com.apple.CoreSimulator.SimRuntime.watchOS-27-0'), null);
  });

  test('picks a plain-size iPhone on the newest iOS', () => {
    const list: SimctlDevices = {
      devices: {
        [ios('27-0')]: [device('iPhone 18', 'old')],
        [ios('27-2')]: [device('iPhone 18 Pro Max', 'max'), device('iPad Air 13-inch', 'ipad'), device('iPhone 18', 'plain'), device('iPhone SE (4th generation)', 'se')],
        'com.apple.CoreSimulator.SimRuntime.watchOS-27-2': [device('Apple Watch', 'watch')],
      },
    };
    assert.equal(pickIphone(list).udid, 'plain');
    assert.equal(pickIphone(list).runtime, ios('27-2'));
  });

  test('prefers one that is already booted', () => {
    const list: SimctlDevices = { devices: { [ios('27-2')]: [device('iPhone 18', 'a'), device('iPhone 18 Pro', 'b', 'Booted')] } };
    assert.equal(pickIphone(list).udid, 'b');
  });

  test('takes any iPhone when there is no plain-size one, and skips unavailable ones', () => {
    const list: SimctlDevices = {
      devices: { [ios('27-2')]: [{ ...device('iPhone 18', 'gone'), isAvailable: false }, device('iPhone 18 Pro Max', 'max')] },
    };
    assert.equal(pickIphone(list).udid, 'max');
  });

  test('fails clearly with no iPhone at all', () => {
    assert.throws(() => pickIphone({ devices: { [ios('27-2')]: [device('iPad Pro', 'ipad')] } }), /No iPhone simulator/);
  });

  test('finds JavaScript and Capacitor errors in the app console', () => {
    const output = [
      '⚡️  Loading app at capacitor://localhost...',
      '⚡️  WebView loaded',
      '⚡️  [log] - HeirFolder ready',
      '⚡️  [error] - TypeError: x is undefined',
      '⚡️  ❌  Cannot register plugin',
    ].join('\n');
    assert.deepEqual(findConsoleProblems(output), ['⚡️  [error] - TypeError: x is undefined', '⚡️  ❌  Cannot register plugin']);
    assert.deepEqual(findConsoleProblems('⚡️  WebView loaded\n⚡️  [log] - fine'), []);
  });
});

/** Downloads and printing on iPhone go to the native share sheet and print panel. */
describe('iPhone downloads', () => {
  test('keeps only a file name, never a path', () => {
    assert.equal(downloadName('heirfolder-assets-template.csv'), 'heirfolder-assets-template.csv');
    assert.equal(downloadName('../../etc/passwd'), 'passwd');
    assert.equal(downloadName('a\\b\\skipped.csv'), 'skipped.csv');
    assert.equal(downloadName(''), 'kinfolio.csv');
    assert.equal(downloadName(null), 'kinfolio.csv');
    assert.equal(downloadName('folder/'), 'kinfolio.csv');
  });

  test('does nothing outside the iPhone app', () => {
    assert.equal(iosFilesBridge(), null);
    // No bridge: no listeners, and window.print is left alone (there's no window in Node at all).
    assert.doesNotThrow(() => useIosFiles(null));
  });
});

/** What App Store Connect checks on upload: a 1024 px square icon with no transparency. */
describe('iPhone app icon and launch screen', () => {
  const png = (path: string) => {
    const bytes = readFileSync(path);
    assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG', `${path} is a PNG`);
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), colorType: bytes[25] };
  };
  const assets = 'mobile/ios/App/App/Assets.xcassets';

  test('the app icon is 1024 x 1024 and opaque (RGB, no alpha channel)', () => {
    assert.deepEqual(png(`${assets}/AppIcon.appiconset/AppIcon-512@2x.png`), { width: 1024, height: 1024, colorType: 2 });
  });

  test('the launch screen is the 2732 px HeirFolder splash on Kin green', () => {
    for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
      assert.deepEqual(png(`${assets}/Splash.imageset/${name}`), { width: 2732, height: 2732, colorType: 2 });
    }
    assert.match(readFileSync('mobile/ios/App/App/Base.lproj/LaunchScreen.storyboard', 'utf8'), /key="backgroundColor" red="0\.1176" green="0\.2745" blue="0\.2118"/);
  });
});
