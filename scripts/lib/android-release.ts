/**
 * Helpers for building and checking the Android release APK in CI.
 */

export interface AndroidVersion {
  /** Shown to people, e.g. "1.2.3". */
  name: string;
  /** What Android compares to decide an APK is newer: must go up with every release. */
  code: number;
}

/**
 * The app's version from a git tag: v1.2.3 becomes name 1.2.3 and code 10203, so each release
 * installs over the one before. Anything that isn't a version tag (a branch, a PR) is a dev build.
 */
export function androidVersion(ref: string): AndroidVersion {
  const match = /^v(\d{1,3})\.(\d{1,2})\.(\d{1,2})$/.exec(ref.trim());
  if (!match) {
    if (/^v[\d.]/.test(ref.trim())) throw new Error(`"${ref}" isn't a release tag like v1.2.3 (minor and patch up to 99)`);
    return { name: '0.0.0-dev', code: 1 };
  }
  const [major, minor, patch] = match.slice(1).map(Number);
  const code = major * 10_000 + minor * 100 + patch;
  if (code < 1) throw new Error('v0.0.0 is not a release: start at v0.0.1');
  return { name: `${major}.${minor}.${patch}`, code };
}

/** A certificate fingerprint as uppercase hex with no separators, whichever tool printed it. */
export function normaliseFingerprint(text: string): string {
  return text.replace(/[^0-9a-f]/gi, '').toUpperCase();
}

/**
 * The SHA-1 of the certificate an APK is signed with, from `apksigner verify --print-certs`.
 * Throws if the output doesn't name exactly one signer.
 */
export function signerSha1(apksignerOutput: string): string {
  const found = [...apksignerOutput.matchAll(/certificate SHA-1 digest:\s*([0-9a-f:]+)/gi)].map((m) => normaliseFingerprint(m[1]));
  const unique = [...new Set(found)];
  if (unique.length !== 1) throw new Error(`Expected one signing certificate, found ${unique.length}`);
  if (unique[0].length !== 40) throw new Error('That is not a SHA-1 fingerprint');
  return unique[0];
}

/** The SHA-1 that `keytool -list -v` prints for the key (the one registered with Google). */
export function keytoolSha1(keytoolOutput: string): string {
  const match = /SHA1:\s*([0-9A-F:]+)/i.exec(keytoolOutput);
  if (!match) throw new Error('keytool printed no SHA1 line');
  return normaliseFingerprint(match[1]);
}
