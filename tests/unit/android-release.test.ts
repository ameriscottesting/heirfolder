import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { androidVersion, keytoolSha1, normaliseFingerprint, signerSha1 } from '../../scripts/lib/android-release';

/** The version and signature checks CI runs on the Android release APK. */
describe('Android release version from the git tag', () => {
  const cases: [string, string, number][] = [
    ['v1.0.0', '1.0.0', 10000],
    ['v1.2.3', '1.2.3', 10203],
    ['v0.1.0', '0.1.0', 100],
    ['v0.0.1', '0.0.1', 1],
    ['v12.34.56', '12.34.56', 123456],
    ['v1.99.99', '1.99.99', 19999],
    [' v2.0.0\n', '2.0.0', 20000],
  ];
  for (const [tag, name, code] of cases) {
    test(`${tag.trim()} is version ${name}, code ${code}`, () => {
      assert.deepEqual(androidVersion(tag), { name, code });
    });
  }

  test('every later release has a higher version code', () => {
    const order = ['v0.0.1', 'v0.0.9', 'v0.1.0', 'v0.9.99', 'v1.0.0', 'v1.0.1', 'v1.10.0', 'v2.0.0'];
    const codes = order.map((t) => androidVersion(t).code);
    assert.deepEqual([...codes].sort((a, b) => a - b), codes);
    assert.equal(new Set(codes).size, codes.length);
  });

  for (const ref of ['main', 'claude/some-branch', '15/merge', '']) {
    test(`"${ref}" is a dev build`, () => {
      assert.deepEqual(androidVersion(ref), { name: '0.0.0-dev', code: 1 });
    });
  }

  for (const bad of ['v.1.1.0', 'v1.2', 'v1.2.3-beta', 'v1.100.0', 'v1.0.100', 'v1.2.3.4', 'v1']) {
    test(`${bad} is refused rather than built as a dev version`, () => {
      assert.throws(() => androidVersion(bad), /release tag like v1\.2\.3/);
    });
  }

  test('v0.0.0 is refused', () => {
    assert.throws(() => androidVersion('v0.0.0'), /start at v0\.0\.1/);
  });
});

describe('Android release signature check', () => {
  const sha1 = 'BD:0F:CA:82:25:41:FF:C2:BB:99:B5:3C:16:FF:1C:01:4E:5B:A0:F6';
  const apksigner = [
    'Signer #1 certificate DN: CN=HeirFolder',
    `Signer #1 certificate SHA-256 digest: ${'ab'.repeat(32)}`,
    `Signer #1 certificate SHA-1 digest: ${sha1.replace(/:/g, '').toLowerCase()}`,
    `Signer #1 certificate MD5 digest: ${'cd'.repeat(16)}`,
  ].join('\n');
  const keytool = `Alias name: kinfolio\n\t SHA1: ${sha1}\n\t SHA256: ${'AB:'.repeat(31)}AB\n`;

  test('reads the signer from apksigner and the key from keytool, and they match', () => {
    assert.equal(signerSha1(apksigner), keytoolSha1(keytool));
    assert.equal(keytoolSha1(keytool), 'BD0FCA822541FFC2BB99B53C16FF1C014E5BA0F6');
  });

  test('a different key does not match', () => {
    assert.notEqual(signerSha1(apksigner.replace('bd0f', '0000')), keytoolSha1(keytool));
  });

  test('the SHA-256 line is never mistaken for the SHA-1', () => {
    assert.equal(signerSha1(apksigner).length, 40);
  });

  test('more than one signer, or none, is an error', () => {
    assert.throws(() => signerSha1(`${apksigner}\nSigner #2 certificate SHA-1 digest: ${'1'.repeat(40)}`), /one signing certificate, found 2/);
    assert.throws(() => signerSha1('Verifies\n'), /found 0/);
  });

  test('keytool output without a SHA1 line is an error', () => {
    assert.throws(() => keytoolSha1('Alias name: kinfolio\n'), /no SHA1/);
  });

  test('fingerprints compare the same with or without colons and in either case', () => {
    assert.equal(normaliseFingerprint('bd:0f:ca'), normaliseFingerprint('BD0FCA'));
  });
});
