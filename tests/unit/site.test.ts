import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';

/**
 * The public site on GitHub Pages: HeirFolder's home page and privacy policy, which Google checks
 * before the sign-in app can be published. Google asks that the home page describes the app and
 * links the privacy policy, and that the policy says what Google data the app uses and why.
 */
const SITE = resolve('site');
const read = (path: string) => readFileSync(join(SITE, path), 'utf8');
const PAGES = ['index.html', 'privacy/index.html'];
const links = (html: string) => [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('public site', () => {
  for (const page of PAGES) {
    test(`${page}: every link inside the site points at a page that exists`, () => {
      for (const href of links(read(page)).filter((l) => !/^(https?:|mailto:|#)/.test(l))) {
        if (href.replace(/^(\.\.\/)*/, '').startsWith('report/')) continue; // added by CI from the Playwright run
        const target = resolve(SITE, dirname(page), href);
        const file = href.endsWith('/') || href === './' || href === '../' ? join(target, 'index.html') : target;
        assert.ok(file.startsWith(SITE), `${href} leaves the site`);
        assert.ok(existsSync(file), `${page} links to ${href}, which doesn't exist`);
      }
    });

    test(`${page}: works on a phone and runs no scripts`, () => {
      const html = read(page);
      assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1"/);
      assert.match(html, /<html lang="en">/);
      assert.doesNotMatch(html, /<script/i);
      assert.equal((html.match(/<h1>/g) ?? []).length, 1);
    });

    test(`${page}: external links are https`, () => {
      for (const href of links(read(page)).filter((l) => /^[a-z]+:/.test(l))) assert.match(href, /^https:\/\//);
    });
  }

  test('the home page describes the app and links the privacy policy', () => {
    const html = read('index.html');
    assert.ok(links(html).includes('privacy/'));
    assert.match(text(html), /Google Drive/);
    assert.match(text(html), /encrypted/i);
  });

  test('there is a download button for every file a release publishes, and no other', () => {
    const release = readFileSync('.github/workflows/release.yml', 'utf8');
    const published = /gh release create "\$TAG" (.+?) --repo/.exec(release)?.[1].split(' ') ?? [];
    const downloads = links(read('index.html')).flatMap((l) => /\/releases\/latest\/download\/(.+)$/.exec(l)?.[1] ?? []);
    assert.ok(published.length > 0);
    assert.deepEqual(downloads.sort(), published.sort());
  });

  test('the Mac instructions get past macOS’s first-open warning', () => {
    const home = text(read('index.html'));
    for (const step of ['Done', 'System Settings', 'Privacy &amp; Security', 'Open Anyway']) assert.ok(home.includes(step), step);
  });

  test('the privacy policy names the one Google permission and why it is used', () => {
    const policy = text(read('privacy/index.html'));
    assert.match(policy, /https:\/\/www\.googleapis\.com\/auth\/drive\.file/);
    for (const heading of ['What HeirFolder accesses', 'How it uses that data', 'How it stores it', 'Sharing', 'Deleting it']) {
      assert.ok(policy.includes(heading), `missing "${heading}"`);
    }
    assert.match(policy, /adheres to the Google API Services User Data Policy\s*, including the Limited Use requirements/);
  });

  test('the permission in the policy is the one the apps ask for', () => {
    const scope = /https:\/\/www\.googleapis\.com\/auth\/drive\.file/;
    assert.match(readFileSync('src/core/drive.ts', 'utf8'), scope);
    assert.match(readFileSync('mobile/android/app/src/main/java/io/github/ameriscottesting/kinfolio/GoogleDrivePlugin.java', 'utf8'), scope);
    assert.match(readFileSync('mobile/ios/App/App/KinfolioGooglePlugin.swift', 'utf8'), scope);
    assert.match(read('privacy/index.html'), scope);
  });
});
