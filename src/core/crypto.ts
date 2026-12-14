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

/** The strongest key-derivation settings Kinfolio will run, so a crafted file can't freeze the app. */
const MAX_KDF = { N: 2 ** 20, r: 16, p: 4 };

const isBase64 = (v: unknown, bytes?: number): v is string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(v) || v.length % 4 !== 0) return false;
  return bytes === undefined || fromBase64(v).length === bytes;
};

const isSealed = (v: Record<string, unknown>): boolean =>
  isBase64(v.iv, 12) && isBase64(v.tag, 16) && isBase64(v.ciphertext);

/**
 * Checks that some text is a Kinfolio vault file before it's stored, e.g. one copied over from
 * another device. It can't check the contents (they're encrypted): opening it with a passphrase
 * does that. Returns the vault, or a message saying what's wrong.
 */
export function parseVaultFile(text: string): VaultFile | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'This is not a Kinfolio vault file';
  }
  const v = raw as Record<string, unknown> | null;
  if (typeof v !== 'object' || v === null || v.format !== 'kinfolio-vault') return 'This is not a Kinfolio vault file';
  if (v.version !== 1) return 'This vault was made by a newer version of Kinfolio';
  const kdf = v.kdf as Record<string, unknown> | null;
  const whole = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max;
  if (
    typeof kdf !== 'object' || kdf === null || kdf.name !== 'scrypt' ||
    !whole(kdf.N, MAX_KDF.N) || ((kdf.N as number) & ((kdf.N as number) - 1)) !== 0 || (kdf.N as number) < 2 ||
    !whole(kdf.r, MAX_KDF.r) || !whole(kdf.p, MAX_KDF.p)
  ) {
    return 'This vault file is damaged';
  }
  const slots = v.keySlots;
  if (
    !Array.isArray(slots) || slots.length !== 2 ||
    !slots.every((s: unknown) => typeof s === 'object' && s !== null && isSealed(s as Record<string, unknown>) && isBase64((s as KeySlot).salt, 16)) ||
    new Set(slots.map((s: KeySlot) => s.role)).size !== 2 ||
    !slots.every((s: KeySlot) => s.role === 'owner' || s.role === 'nextOfKin')
  ) {
    return 'This vault file is damaged';
  }
  const payload = v.payload as Record<string, unknown> | null;
  if (typeof payload !== 'object' || payload === null || !isSealed(payload)) return 'This vault file is damaged';
  const pickSealed = (s: Record<string, unknown>): Sealed => ({ iv: s.iv as string, tag: s.tag as string, ciphertext: s.ciphertext as string });
  // Rebuild it from the known fields only, so nothing else in the file is ever kept.
  return {
    format: 'kinfolio-vault',
    version: 1,
    kdf: { name: 'scrypt', N: kdf.N as number, r: kdf.r as number, p: kdf.p as number },
    keySlots: (slots as KeySlot[]).map((s) => ({ role: s.role, salt: s.salt, ...pickSealed(s as unknown as Record<string, unknown>) })),
    payload: pickSealed(payload),
  };
}
