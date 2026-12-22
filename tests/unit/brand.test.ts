import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

/**
 * One brand everywhere (logo/heirfolder-v1 in the project files, logo A3, crossbar centred): the app's pages (which the Windows
 * app, Android and iPhone all show), the public site, and each platform's own icon.
 */
const GREEN = '#1e4636';
const GOLD = '#e3a93f';
const read = (path: string) => readFileSync(path, 'utf8');

describe('HeirFolder brand', () => {
  test("the app's pages and the public site use Kin green and Key gold", () => {
    for (const css of ['public/styles.css', 'site/site.css']) {
      const text = read(css).toLowerCase();
      assert.match(text, new RegExp(`--accent: ${GREEN};`), `${css} accent is Kin green`);
      assert.match(text, new RegExp(`--gold: ${GOLD};`), `${css} has Key gold`);
    }
  });

  test('the app and the site show the same logo and tab icon', () => {
    for (const name of ['heirfolder-logo.svg', 'heirfolder-favicon.svg']) {
      assert.equal(read(`site/brand/${name}`), read(`public/brand/${name}`), `${name} is the same in both`);
    }
    assert.match(read('public/index.html'), /rel="icon" type="image\/svg\+xml" href="\/brand\/heirfolder-favicon\.svg"/);
  });

  test('Android: the adaptive icon and the splash screen sit on Kin green', () => {
    assert.match(read('mobile/android/app/src/main/res/values/ic_launcher_background.xml').toLowerCase(), new RegExp(`>${GREEN}<`));
    assert.match(read('mobile/android/app/src/main/res/values/styles.xml'), /windowSplashScreenBackground">@color\/ic_launcher_background/);
  });

  test('Windows: HeirFolder.exe gets an icon file with a 256 px image', () => {
    const ico = readFileSync('build-assets/heirfolder.ico');
    assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'an .ico file');
    const count = ico.readUInt16LE(4);
    // Each directory entry is 16 bytes; a width byte of 0 means 256.
    const widths = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    assert.ok(widths.includes(256) && widths.includes(16), `sizes ${widths.join(', ')}`);
    assert.match(read('scripts/build-exe.ts'), /build-assets', 'heirfolder\.ico'/);
  });
});
