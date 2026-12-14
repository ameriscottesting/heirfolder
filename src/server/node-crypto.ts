import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import type { CryptoEngine } from '../core/crypto.js';

/** The vault's crypto primitives, from Node's built-in crypto module. */
export const nodeCrypto: CryptoEngine = {
  randomBytes: (length) => new Uint8Array(randomBytes(length)),

  scrypt: (passphrase, salt, kdf) =>
    new Promise((resolve, reject) => {
      scrypt(passphrase, salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r * 2 }, (err, key) =>
        err ? reject(err) : resolve(new Uint8Array(key)),
      );
    }),

  aesGcmEncrypt: async (key, iv, plaintext, aad) => {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { ciphertext: new Uint8Array(ciphertext), tag: new Uint8Array(cipher.getAuthTag()) };
  },

  aesGcmDecrypt: async (key, iv, ciphertext, tag, aad) => {
    // Insist on the full 16-byte tag: Node would otherwise accept a cut-down one, which is far
    // easier to forge.
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
  },
};
