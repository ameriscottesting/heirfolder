import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';
import { fromBase64, toBase64 } from '../../src/core/bytes';
import {
  createVaultFile,
  openSlot,
  readPayload,
  writePayload,
  WrongPassphraseError,
  type CryptoEngine,
  type KdfParams,
  type VaultFile,
} from '../../src/core/crypto';
import { webCrypto } from '../../src/core/web-crypto';
import { nodeCrypto } from '../../src/server/node-crypto';
import {
  GOLDEN_NODE_VAULT,
  GOLDEN_NODE_VAULT_DEFAULT_KDF,
  GOLDEN_PASSPHRASES,
  GOLDEN_PLAINTEXT,
  GOLDEN_WEB_VAULT,
} from '../data/golden-vaults';

/**
 * The desktop app encrypts with Node's crypto; the phone and browser build with Web Crypto plus
 * @noble/hashes for scrypt. Both must read and write exactly the same vault format, or a vault
 * synced from one device would not open on the other.
 */

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const pass = { owner: 'owner-passphrase-123', nextOfKin: 'family-passphrase-456' };
const ENGINES: [string, CryptoEngine][] = [['Node', nodeCrypto], ['Web', webCrypto]];
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

describe('scrypt is the same in both engines', () => {
  // RFC 7914, section 12: the published test vectors (the two cheap ones).
  const vectors: [string, string, KdfParams, number, string][] = [
    ['', '', { name: 'scrypt', N: 16, r: 1, p: 1 }, 64,
      '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906'],
    ['password', 'NaCl', { name: 'scrypt', N: 1024, r: 8, p: 16 }, 64,
      'fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640'],
  ];
  for (const [password, salt, kdf, , expected] of vectors) {
    for (const [name, engine] of ENGINES) {
      test(`${name}: RFC 7914 vector "${password}"/"${salt}" N=${kdf.N}`, async () => {
        // The engines always derive 32 bytes (an AES-256 key): the first half of the 64-byte vector.
        const key = await engine.scrypt(password, new TextEncoder().encode(salt), kdf);
        assert.equal(hex(key), expected.slice(0, 64));
      });
    }
  }

  test('random passphrases and salts give the same key in both', async () => {
    for (let i = 0; i < 5; i++) {
      const passphrase = randomBytes(12).toString('base64');
      const salt = new Uint8Array(randomBytes(16));
      assert.equal(hex(await webCrypto.scrypt(passphrase, salt, FAST)), hex(await nodeCrypto.scrypt(passphrase, salt, FAST)));
    }
  });
});

describe('AES-256-GCM is the same in both engines', () => {
  test('same key, IV and data give the same ciphertext and tag', async () => {
    for (const size of [0, 1, 15, 16, 17, 1000]) {
      const key = new Uint8Array(randomBytes(32));
      const iv = new Uint8Array(randomBytes(12));
      const data = new Uint8Array(randomBytes(size));
      const aad = new TextEncoder().encode('payload');
      const a = await nodeCrypto.aesGcmEncrypt(key, iv, data, aad);
      const b = await webCrypto.aesGcmEncrypt(key, iv, data, aad);
      assert.equal(hex(a.ciphertext), hex(b.ciphertext), `ciphertext, ${size} bytes`);
      assert.equal(hex(a.tag), hex(b.tag), `tag, ${size} bytes`);
      assert.equal(hex(await webCrypto.aesGcmDecrypt(key, iv, a.ciphertext, a.tag, aad)), hex(data));
      assert.equal(hex(await nodeCrypto.aesGcmDecrypt(key, iv, b.ciphertext, b.tag, aad)), hex(data));
    }
  });

  for (const [name, engine] of ENGINES) {
    test(`${name}: refuses a cut-down authentication tag`, async () => {
      const key = new Uint8Array(randomBytes(32));
      const iv = new Uint8Array(randomBytes(12));
      const aad = new TextEncoder().encode('payload');
      const { ciphertext, tag } = await engine.aesGcmEncrypt(key, iv, new TextEncoder().encode('secret'), aad);
      await assert.rejects(engine.aesGcmDecrypt(key, iv, ciphertext, tag.slice(0, 4), aad));
    });

    test(`${name}: refuses data sealed for another purpose (wrong AAD)`, async () => {
      const key = new Uint8Array(randomBytes(32));
      const iv = new Uint8Array(randomBytes(12));
      const { ciphertext, tag } = await engine.aesGcmEncrypt(key, iv, new TextEncoder().encode('secret'), new TextEncoder().encode('slot:nextOfKin'));
      await assert.rejects(engine.aesGcmDecrypt(key, iv, ciphertext, tag, new TextEncoder().encode('slot:owner')));
    });
  }
});

describe('fixed vault files open in both engines', () => {
  const goldens: [string, VaultFile][] = [
    ['made by Node', GOLDEN_NODE_VAULT],
    ['made by Web Crypto', GOLDEN_WEB_VAULT],
  ];
  for (const [label, file] of goldens) {
    for (const [name, engine] of ENGINES) {
      test(`${name} opens the vault ${label}, with both passphrases and the right roles`, async () => {
        const owner = await openSlot(engine, file, GOLDEN_PASSPHRASES.owner);
        const family = await openSlot(engine, file, GOLDEN_PASSPHRASES.nextOfKin);
        assert.equal(owner.role, 'owner');
        assert.equal(family.role, 'nextOfKin');
        assert.equal(await readPayload(engine, file, owner.dataKey), GOLDEN_PLAINTEXT);
        assert.equal(await readPayload(engine, file, family.dataKey), GOLDEN_PLAINTEXT);
      });

      test(`${name} refuses a wrong passphrase on the vault ${label}`, async () => {
        await assert.rejects(openSlot(engine, file, 'golden-owner-passphrasE'), WrongPassphraseError);
      });
    }
  }

  test('a vault with the real key-derivation setting opens in the Web engine', async () => {
    const owner = await openSlot(webCrypto, GOLDEN_NODE_VAULT_DEFAULT_KDF, GOLDEN_PASSPHRASES.owner);
    assert.equal(owner.role, 'owner');
    assert.equal(await readPayload(webCrypto, GOLDEN_NODE_VAULT_DEFAULT_KDF, owner.dataKey), GOLDEN_PLAINTEXT);
  });
});

describe('a vault can move between engines and back', () => {
  for (const [from, makeWith] of ENGINES) {
    for (const [to, openWith] of ENGINES) {
      if (from === to) continue;
      test(`made by ${from}, edited by ${to}, read again by ${from}`, async () => {
        const { file } = await createVaultFile(makeWith, '{"step":1}', pass, FAST);
        const { dataKey } = await openSlot(openWith, file, pass.owner);
        const edited = await writePayload(openWith, file, dataKey, '{"step":2}');
        const reopened = await openSlot(makeWith, edited, pass.nextOfKin);
        assert.equal(await readPayload(makeWith, edited, reopened.dataKey), '{"step":2}');
      });
    }
  }

  for (const [name, engine] of ENGINES) {
    test(`${name}: a flipped bit anywhere in the payload is caught`, async () => {
      const { file, dataKey } = await createVaultFile(engine, 'x'.repeat(64), pass, FAST);
      const bytes = fromBase64(file.payload.ciphertext);
      for (const index of [0, 31, 63]) {
        const tampered = bytes.slice();
        tampered[index] ^= 0x01;
        await assert.rejects(readPayload(engine, { ...file, payload: { ...file.payload, ciphertext: toBase64(tampered) } }, dataKey));
      }
    });
  }
});
