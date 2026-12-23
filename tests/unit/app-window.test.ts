import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CONSOLE, subsystemOf, useWindowsSubsystem, WINDOWED } from '../../scripts/lib/windows-subsystem';
import { browserCandidates, findBrowser, windowArgs, windowClosed, windowProfileDir, type AppWindow } from '../../src/server/app-window';

const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\Sam\\AppData\\Local' };
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

describe('finding a browser for the window', () => {
  const cases: [string, string[], string | null][] = [
    ['Edge when both are installed', [CHROME, EDGE], EDGE],
    ['Chrome when Edge has been removed', [CHROME], CHROME],
    ['nothing when neither is installed', [], null],
  ];
  for (const [name, installed, expected] of cases) {
    test(name, () => assert.equal(findBrowser(env, (p) => installed.includes(p)), expected));
  }

  test('skips folders Windows did not name', () => assert.deepEqual(browserCandidates({}), []));
});

describe('the window', () => {
  test('has its own browser profile for each port, outside the data folder', () => {
    assert.equal(windowProfileDir(env, 4310), 'C:\\Users\\Sam\\AppData\\Local\\HeirFolder\\window-4310');
    assert.notEqual(windowProfileDir(env, 4310), windowProfileDir(env, 4311));
    assert.equal(windowProfileDir({}, 4310), null);
  });

  test('opens the page in app mode, does not stay in the background, and does not sync', () => {
    const args = windowArgs('http://localhost:4310', 'C:\\p q');
    for (const arg of ['--app=http://localhost:4310', '--user-data-dir=C:\\p q', '--disable-background-mode', '--disable-sync']) {
      assert.ok(args.includes(arg), arg);
    }
  });
});

describe('noticing the window has been closed', () => {
  /** A window whose process ends, and whose profile is in use, at the times given (ms from now). */
  function fakeWindow({ exitAt, code = 0, usedFrom = 0, usedTo = 0 }: { exitAt: number; code?: number; usedFrom?: number; usedTo?: number }): AppWindow {
    const start = Date.now();
    const at = () => Date.now() - start;
    return {
      exited: new Promise((done) => setTimeout(() => done(code), exitAt)),
      inUse: () => at() >= usedFrom && at() < usedTo,
    };
  }
  const timing = { settleMs: 300, pollMs: 5 };
  const timed = async (window: AppWindow) => {
    const start = Date.now();
    const result = await windowClosed(window, timing);
    return { result, ms: Date.now() - start };
  };

  test('closed: the process ends and the profile is released', async () => {
    const { result, ms } = await timed(fakeWindow({ exitAt: 60, usedTo: 60 }));
    assert.equal(result, 'closed');
    assert.ok(ms < 250, `should not wait for the settle time (took ${ms} ms)`);
  });

  test('handed over to a window that was already open: waits for that one', async () => {
    const { result, ms } = await timed(fakeWindow({ exitAt: 10, usedTo: 450 }));
    assert.equal(result, 'closed');
    assert.ok(ms >= 440, `returned while the window was open (${ms} ms)`);
  });

  test('the browser restarts itself: a short gap is not a close', async () => {
    const { result, ms } = await timed(fakeWindow({ exitAt: 10, usedFrom: 120, usedTo: 450 }));
    assert.equal(result, 'closed');
    assert.ok(ms >= 440, `returned while the window was open (${ms} ms)`);
  });

  test('the browser never starts: failed, so the default browser can be used', async () => {
    assert.equal((await timed(fakeWindow({ exitAt: 10, code: -1 }))).result, 'failed');
  });
});

describe('the .exe opens no terminal', () => {
  function fakeExe(subsystem: number): Buffer {
    const exe = Buffer.alloc(512);
    exe.write('MZ', 0, 'latin1');
    exe.writeUInt32LE(0x80, 0x3c);
    exe.write('PE\0\0', 0x80, 'latin1');
    exe.writeUInt16LE(subsystem, 0x80 + 92);
    return exe;
  }

  test('switches a console program to a windowed one, changing nothing else', () => {
    const before = fakeExe(CONSOLE);
    const after = useWindowsSubsystem(before);
    assert.equal(subsystemOf(after), WINDOWED);
    assert.equal(subsystemOf(before), CONSOLE);
    assert.deepEqual([...after.keys()].filter((i) => after[i] !== before[i]), [0x80 + 92]);
  });

  test('refuses anything that is not a Windows program', () => {
    assert.throws(() => useWindowsSubsystem(Buffer.from('\x7fELF')), /Not a Windows executable/);
    assert.throws(() => useWindowsSubsystem(Buffer.alloc(512)), /Not a Windows executable/);
    assert.throws(() => useWindowsSubsystem(fakeExe(1)), /Unexpected subsystem/);
  });
});
