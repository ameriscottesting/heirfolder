import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { DEFAULT_PORT, dataDirFor, openCommand, portFor } from '../../src/server/launcher';
import { diskFiles, embeddedFiles, staticPath } from '../../src/server/static-files';

describe('the .exe launcher', () => {
  const execPath = join('C:', 'Users', 'Sam', 'Downloads', 'HeirFolder.exe');
  const beside = join('C:', 'Users', 'Sam', 'Downloads', 'data');
  const APPDATA = join('C:', 'Users', 'Sam', 'AppData', 'Roaming');
  const having = (...paths: string[]) => (path: string) => paths.includes(path);

  test('keeps data in the Windows user folder, away from the program', () => {
    assert.equal(dataDirFor({ APPDATA }, true, execPath, having()), join(APPDATA, 'HeirFolder'));
  });

  for (const file of ['profiles.json', 'vault.kinfolio.json']) {
    test(`keeps using a "data" folder next to the .exe that has ${file}`, () => {
      assert.equal(dataDirFor({ APPDATA }, true, execPath, having(join(beside, file))), beside);
    });
  }

  test('a "data" folder that isn\'t HeirFolder\'s is left alone', () => {
    assert.equal(dataDirFor({ APPDATA }, true, execPath, having(beside, join(beside, 'holiday.csv'))), join(APPDATA, 'HeirFolder'));
  });

  test('away from Windows, data stays next to the program', () => {
    assert.equal(dataDirFor({}, true, execPath, having()), beside);
  });

  test('from source, the data folder is in the current folder', () => {
    assert.equal(dataDirFor({}, false, '/usr/bin/node'), resolve('data'));
  });

  test('KINFOLIO_DATA_DIR wins either way', () => {
    assert.equal(dataDirFor({ KINFOLIO_DATA_DIR: 'elsewhere' }, true, '/x/HeirFolder.exe'), resolve('elsewhere'));
  });

  test(`uses port ${DEFAULT_PORT} unless PORT says otherwise`, () => {
    assert.equal(portFor({}), 4310);
    assert.equal(portFor({ PORT: '5000' }), 5000);
    for (const bad of ['0', '70000', 'abc', '43.1']) {
      assert.throws(() => portFor({ PORT: bad }), /PORT must be a number/, bad);
    }
  });

  test('opens the page with each system’s own command', () => {
    const url = 'http://localhost:4310';
    assert.deepEqual(openCommand('win32', url), ['rundll32', ['url.dll,FileProtocolHandler', url]]);
    assert.deepEqual(openCommand('darwin', url), ['open', [url]]);
    assert.deepEqual(openCommand('linux', url), ['xdg-open', [url]]);
  });
});

describe('serving the page’s files', () => {
  const cases: [string, string | null][] = [
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/js/client/main.js', 'js/client/main.js'],
    ['//styles.css', 'styles.css'],
    ['/js/../styles.css', 'styles.css'],
    ['/%2e%2e/%2e%2e/etc/passwd', 'etc/passwd'], // the leading "/" absorbs the "..": still inside
    ['/a\\..\\..\\secret.txt', 'secret.txt'],
    ['/%E0%A4%A', null], // broken percent-encoding
    ['/x%00.js', null],
  ];
  for (const [url, expected] of cases) {
    test(`${url} -> ${expected}`, () => assert.equal(staticPath(url), expected));
  }

  test('from disk: reads files inside the folder only', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'kinfolio-static-'));
    const dir = join(parent, 'public');
    mkdirSync(join(dir, 'js'), { recursive: true });
    writeFileSync(join(dir, 'js', 'app.js'), 'ok');
    writeFileSync(join(parent, 'secret.txt'), 'secret');
    const files = diskFiles(dir);
    assert.equal((await files.read('js/app.js'))?.toString(), 'ok');
    assert.equal(await files.read('missing.js'), null);
    assert.equal(await files.read('../secret.txt'), null);
    assert.equal(await files.read('js'), null, 'a folder is not a file');
  });

  test('embedded in the .exe: reads assets by key, and a missing one is null', async () => {
    const assets: Record<string, string> = { 'index.html': '<!doctype html>' };
    const files = embeddedFiles((key) => {
      if (!(key in assets)) throw new Error(`No asset ${key}`);
      return new TextEncoder().encode(assets[key]).buffer as ArrayBuffer;
    });
    assert.equal((await files.read('index.html'))?.toString(), '<!doctype html>');
    assert.equal(await files.read('nope.css'), null);
  });
});
