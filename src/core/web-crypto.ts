import { scryptAsync } from '@noble/hashes/scrypt.js';
import type { CryptoEngine } from './crypto.js';

/**
 * The vault's crypto primitives from the Web Crypto API, for running HeirFolder in a browser or an
 * Android WebView with no server.
 *
 * - AES-256-GCM comes from the platform (crypto.subtle), the same algorithm Node uses.
 * - Web Crypto has no scrypt, so scrypt comes from @noble/hashes, an audited, dependency-free
 *   implementation. The async version yields to the page every few milliseconds, so the screen
 *   doesn't freeze while a passphrase is checked.
 *
 * Vaults made with this engine and with Node's (src/server/node-crypto.ts) are interchangeable:
 * tests/unit/web-crypto.test.ts opens each with the other, and checks fixed vault files.
 */

const TAG_BYTES = 16;

/** A copy backed by a plain ArrayBuffer, which is what crypto.subtle's types ask for. */
const buf = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

async function aesKey(raw: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', buf(raw), { name: 'AES-GCM' }, false, [usage]);
}

export const webCrypto: CryptoEngine = {
  randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),

  scrypt: (passphrase, salt, kdf) =>
    scryptAsync(passphrase, salt, { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32, maxmem: 128 * kdf.N * kdf.r * 2 }),

  aesGcmEncrypt: async (key, iv, plaintext, aad) => {
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: buf(iv), additionalData: buf(aad), tagLength: TAG_BYTES * 8 },
        await aesKey(key, 'encrypt'),
        buf(plaintext),
      ),
    );
    // Web Crypto appends the tag to the ciphertext; the vault format stores them separately.
    return { ciphertext: sealed.slice(0, -TAG_BYTES), tag: sealed.slice(-TAG_BYTES) };
  },

  aesGcmDecrypt: async (key, iv, ciphertext, tag, aad) => {
    if (tag.length !== TAG_BYTES) throw new Error('Bad authentication tag');
    const sealed = new Uint8Array(ciphertext.length + TAG_BYTES);
    sealed.set(ciphertext);
    sealed.set(tag, ciphertext.length);
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: buf(iv), additionalData: buf(aad), tagLength: TAG_BYTES * 8 },
        await aesKey(key, 'decrypt'),
        sealed,
      ),
    );
  },
};
