import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { BUNDLE_ID, checksumFor, infoPlist } from '../../scripts/lib/mac-app';

describe('building the Mac app', () => {
  const valueOf = (plist: string, key: string) => new RegExp(`<key>${key}</key><string>([^<]*)</string>`).exec(plist)?.[1];

  test('a release carries the tag’s version', () => {
    const plist = infoPlist('1.9.0');
    assert.equal(valueOf(plist, 'CFBundleShortVersionString'), '1.9.0');
    assert.equal(valueOf(plist, 'CFBundleVersion'), '1.9.0');
    assert.equal(valueOf(plist, 'CFBundleIdentifier'), BUNDLE_ID);
  });

  test('a test build’s number has digits only, as macOS needs', () => {
    assert.equal(valueOf(infoPlist('0.0.0-dev'), 'CFBundleVersion'), '0.0.0');
  });

  test('says why macOS asks about the local network', () => {
    assert.match(valueOf(infoPlist('1.9.0'), 'NSLocalNetworkUsageDescription') ?? '', /printers/);
  });

  test('finds the checksum of exactly the file asked for', () => {
    const [a, b] = ['a'.repeat(64), 'b'.repeat(64)];
    const sums = `${a}  node-v22.1.0-darwin-arm64.tar.gz\n${b}  node-v22.1.0-darwin-x64.tar.gz\n`;
    assert.equal(checksumFor(sums, 'node-v22.1.0-darwin-x64.tar.gz'), b);
    assert.throws(() => checksumFor(sums, 'node-v22.1.0-darwin-x64.tar'), /No checksum/);
  });

  test('the window and the server agree on their settings', () => {
    const swift = readFileSync('mac/HeirFolder/main.swift', 'utf8');
    const server = ['launcher', 'start'].map((name) => readFileSync(`src/server/${name}.ts`, 'utf8')).join('\n');
    const names = [...swift.matchAll(/env\["(KINFOLIO_\w+)"\] = /g)].map((m) => m[1]);
    assert.ok(names.length >= 5);
    for (const name of names) assert.ok(server.includes(`env.${name}`), name);
  });
});

describe('the server behind the Mac app’s window', () => {
  test('answers until its input ends, then stops cleanly', { timeout: 30_000 }, async () => {
    const port = 4391;
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/launcher.ts'], {
      stdio: ['pipe', 'ignore', 'pipe'],
      env: {
        ...process.env,
        PORT: String(port),
        KINFOLIO_LAUNCHER: '1',
        KINFOLIO_NO_BROWSER: '1',
        KINFOLIO_STOP_WITH_INPUT: '1',
        KINFOLIO_RATES_URL: 'off',
        KINFOLIO_DATA_DIR: mkdtempSync(join(tmpdir(), 'heirfolder-mac-')),
      },
    });
    const answers = () => fetch(`http://localhost:${port}/api/health`).then((r) => r.ok, () => false);
    try {
      while (!(await answers())) {
        assert.equal(child.exitCode, null, 'it stopped before it started');
        await new Promise((done) => setTimeout(done, 50));
      }
      const exit = once(child, 'exit');
      child.stdin.end();
      assert.deepEqual(await exit, [0, null]);
      assert.equal(await answers(), false);
    } finally {
      child.kill();
    }
  });
});
