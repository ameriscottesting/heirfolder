import { fromBase64, fromUtf8, toBase64, utf8 } from './bytes.js';
import type { Role } from '../shared/types.js';
import { MIN_PASSPHRASE_LENGTH } from '../shared/profiles.js';

/**
 * Envelope encryption.
 *
 * The vault contents are encrypted once with a random 256-bit data key (AES-256-GCM).
 * That data key is then "wrapped" (encrypted) separately with a key derived from each
 * person's passphrase — one slot for the owner, one for the next of kin. Either passphrase
 * can open the vault, the slot that opens it decides the role, and changing one
 * passphrase never requires re-encrypting the data.
 *
 * The file format lives here, in the core. The actual primitives (scrypt, AES-256-GCM, random
 * bytes) come from a CryptoEngine, so the same code runs on the Node server (node:crypto) and,
 * later, on a phone (WebCrypto). Both must produce and read byte-for-byte the same format.
 */

export interface KdfParams {
  name: 'scrypt';
  N: number;
  r: number;
  p: number;
}

export interface Sealed {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface KeySlot extends Sealed {
  role: Role;
  salt: string;
}

export interface VaultFile {
  format: 'kinfolio-vault';
  version: 1;
  kdf: KdfParams;
  keySlots: KeySlot[];
  payload: Sealed;
}

/** The primitives the vault format needs. All keys are 32 bytes, IVs 12 bytes and tags 16 bytes. */
export interface CryptoEngine {
  randomBytes(length: number): Uint8Array;
  /** scrypt with a 32-byte output. The passphrase is already NFC-normalised. */
  scrypt(passphrase: string, salt: Uint8Array, kdf: KdfParams): Promise<Uint8Array>;
  aesGcmEncrypt(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<{ ciphertext: Uint8Array; tag: Uint8Array }>;
  /** Must reject if the key is wrong or anything was tampered with. */
  aesGcmDecrypt(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array, tag: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
}

export const DEFAULT_KDF: KdfParams = { name: 'scrypt', N: 2 ** 15, r: 8, p: 1 };
export { MIN_PASSPHRASE_LENGTH } from '../shared/profiles.js';

export class WrongPassphraseError extends Error {
  constructor() {
    super('Passphrase did not match any key slot');
  }
}

function deriveKey(engine: CryptoEngine, passphrase: string, salt: Uint8Array, kdf: KdfParams): Promise<Uint8Array> {
  return engine.scrypt(passphrase.normalize('NFC'), salt, kdf);
}

export async function seal(engine: CryptoEngine, key: Uint8Array, plaintext: Uint8Array, aad: string): Promise<Sealed> {
  const iv = engine.randomBytes(12);
  const { ciphertext, tag } = await engine.aesGcmEncrypt(key, iv, plaintext, utf8(aad));
  return { iv: toBase64(iv), tag: toBase64(tag), ciphertext: toBase64(ciphertext) };
}

/** Rejects if the key is wrong or the data has been tampered with. */
export function unseal(engine: CryptoEngine, key: Uint8Array, sealed: Sealed, aad: string): Promise<Uint8Array> {
  return engine.aesGcmDecrypt(key, fromBase64(sealed.iv), fromBase64(sealed.ciphertext), fromBase64(sealed.tag), utf8(aad));
}

async function makeSlot(engine: CryptoEngine, role: Role, passphrase: string, dataKey: Uint8Array, kdf: KdfParams): Promise<KeySlot> {
  const salt = engine.randomBytes(16);
  const wrapped = await seal(engine, await deriveKey(engine, passphrase, salt, kdf), dataKey, `slot:${role}`);
  return { role, salt: toBase64(salt), ...wrapped };
}

export async function createVaultFile(
  engine: CryptoEngine,
  plaintext: string,
  passphrases: Record<Role, string>,
  kdf: KdfParams = DEFAULT_KDF,
): Promise<{ file: VaultFile; dataKey: Uint8Array }> {
  if (passphrases.owner === passphrases.nextOfKin) {
    throw new Error('Owner and next-of-kin passphrases must be different');
  }
  for (const p of Object.values(passphrases)) {
    if (p.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`Passphrases must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
    }
  }
  const dataKey = engine.randomBytes(32);
  const file: VaultFile = {
    format: 'kinfolio-vault',
    version: 1,
    kdf,
    keySlots: [
      await makeSlot(engine, 'owner', passphrases.owner, dataKey, kdf),
      await makeSlot(engine, 'nextOfKin', passphrases.nextOfKin, dataKey, kdf),
    ],
    payload: await seal(engine, dataKey, utf8(plaintext), 'payload'),
  };
  return { file, dataKey };
}

/** Try the passphrase against every slot. Returns the role it unlocks and the data key. */
export async function openSlot(engine: CryptoEngine, file: VaultFile, passphrase: string): Promise<{ role: Role; dataKey: Uint8Array }> {
  for (const slot of file.keySlots) {
    const key = await deriveKey(engine, passphrase, fromBase64(slot.salt), file.kdf);
    try {
      const dataKey = await unseal(engine, key, slot, `slot:${slot.role}`);
      return { role: slot.role, dataKey };
    } catch {
      // Wrong key for this slot; try the next one.
    } finally {
      key.fill(0);
    }
  }
  throw new WrongPassphraseError();
}

export async function readPayload(engine: CryptoEngine, file: VaultFile, dataKey: Uint8Array): Promise<string> {
  return fromUtf8(await unseal(engine, dataKey, file.payload, 'payload'));
}

export async function writePayload(engine: CryptoEngine, file: VaultFile, dataKey: Uint8Array, plaintext: string): Promise<VaultFile> {
  return { ...file, payload: await seal(engine, dataKey, utf8(plaintext), 'payload') };
}
