import assert from 'node:assert/strict';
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
      '⚡️  [log] - Kinfolio ready',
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
    assert.equal(downloadName('kinfolio-assets-template.csv'), 'kinfolio-assets-template.csv');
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
