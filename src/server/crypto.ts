import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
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

export const DEFAULT_KDF: KdfParams = { name: 'scrypt', N: 2 ** 15, r: 8, p: 1 };
export { MIN_PASSPHRASE_LENGTH } from '../shared/profiles.js';

export class WrongPassphraseError extends Error {
  constructor() {
    super('Passphrase did not match any key slot');
  }
}

function deriveKey(passphrase: string, salt: Buffer, kdf: KdfParams): Buffer {
  return scryptSync(passphrase.normalize('NFC'), salt, 32, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: 128 * kdf.N * kdf.r * 2,
  });
}

export function seal(key: Buffer, plaintext: Buffer, aad: string): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

/** Throws if the key is wrong or the data has been tampered with. */
export function unseal(key: Buffer, sealed: Sealed, aad: string): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]);
}

function makeSlot(role: Role, passphrase: string, dataKey: Buffer, kdf: KdfParams): KeySlot {
  const salt = randomBytes(16);
  const wrapped = seal(deriveKey(passphrase, salt, kdf), dataKey, `slot:${role}`);
  return { role, salt: salt.toString('base64'), ...wrapped };
}

export function createVaultFile(
  plaintext: string,
  passphrases: Record<Role, string>,
  kdf: KdfParams = DEFAULT_KDF,
): { file: VaultFile; dataKey: Buffer } {
  if (passphrases.owner === passphrases.nextOfKin) {
    throw new Error('Owner and next-of-kin passphrases must be different');
  }
  for (const p of Object.values(passphrases)) {
    if (p.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`Passphrases must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
    }
  }
  const dataKey = randomBytes(32);
  const file: VaultFile = {
    format: 'kinfolio-vault',
    version: 1,
    kdf,
    keySlots: [
      makeSlot('owner', passphrases.owner, dataKey, kdf),
      makeSlot('nextOfKin', passphrases.nextOfKin, dataKey, kdf),
    ],
    payload: seal(dataKey, Buffer.from(plaintext, 'utf8'), 'payload'),
  };
  return { file, dataKey };
}

/** Try the passphrase against every slot. Returns the role it unlocks and the data key. */
export function openSlot(file: VaultFile, passphrase: string): { role: Role; dataKey: Buffer } {
  for (const slot of file.keySlots) {
    const key = deriveKey(passphrase, Buffer.from(slot.salt, 'base64'), file.kdf);
    try {
      const dataKey = unseal(key, slot, `slot:${slot.role}`);
      return { role: slot.role, dataKey };
    } catch {
      // Wrong key for this slot; try the next one.
    }
  }
  throw new WrongPassphraseError();
}

export function readPayload(file: VaultFile, dataKey: Buffer): string {
  return unseal(dataKey, file.payload, 'payload').toString('utf8');
}

export function writePayload(file: VaultFile, dataKey: Buffer, plaintext: string): VaultFile {
  return { ...file, payload: seal(dataKey, Buffer.from(plaintext, 'utf8'), 'payload') };
}

