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
  /**
   * Version 2: which passphrase this is. "owner" for the owner; for family, "family" (the first one)
   * or a random id. Version 1 files have no ids: their slots are "owner" and "family".
   */
  id?: string;
}

/**
 * Version 1 holds two passphrases: the owner's and one shared family passphrase.
 * Version 2 holds the owner's and up to MAX_FAMILY_PASSPHRASES family passphrases, one per person,
 * plus a keyring only the owner can open (see family-keys.ts).
 */
export interface VaultFile {
  format: 'kinfolio-vault';
  version: 1 | 2;
  kdf: KdfParams;
  keySlots: KeySlot[];
  /** Version 2: the owner's keyring, sealed with the owner's passphrase key. */
  keyring?: Sealed;
  payload: Sealed;
}

/** The most family passphrases one vault holds. Each one adds a little time to every sign-in. */
export const MAX_FAMILY_PASSPHRASES = 8;

/** A slot's id, for version 1 files too. */
export const slotId = (slot: KeySlot): string => slot.id ?? (slot.role === 'owner' ? 'owner' : 'family');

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

/**
 * A new key slot for a passphrase. Returns the slot and the key made from the passphrase (its
 * "slot key"), which the caller must wipe when done with it.
 */
export async function makeSlot(
  engine: CryptoEngine,
  role: Role,
  id: string,
  passphrase: string,
  dataKey: Uint8Array,
  kdf: KdfParams,
): Promise<{ slot: KeySlot; slotKey: Uint8Array }> {
  const salt = engine.randomBytes(16);
  const slotKey = await deriveKey(engine, passphrase, salt, kdf);
  const wrapped = await seal(engine, slotKey, dataKey, `slot:${role}`);
  return { slot: { id, role, salt: toBase64(salt), ...wrapped }, slotKey };
}

/** The same slot, wrapping a different data key: same salt, so the same passphrase opens it. */
export async function rewrapSlot(engine: CryptoEngine, slot: KeySlot, slotKey: Uint8Array, dataKey: Uint8Array): Promise<KeySlot> {
  return { id: slotId(slot), role: slot.role, salt: slot.salt, ...(await seal(engine, slotKey, dataKey, `slot:${slot.role}`)) };
}

/** One family member's entry in the owner's keyring. */
export interface KeyringEntry {
  /** The slot's id. */
  id: string;
  /** Who it's for, e.g. "Maria". */
  name: string;
  /** Their slot key (base64), so the owner can re-lock the vault for them without their passphrase. */
  key: string;
  addedAt: string;
  /** The Google account the vault is shared with for them, and Drive's id for that access. */
  share?: { email: string; permissionId: string; sharedAt: string };
}

/** What only the owner can read: who each family passphrase is for, and its slot key. */
export interface Keyring {
  family: KeyringEntry[];
}

export function sealKeyring(engine: CryptoEngine, ownerKey: Uint8Array, keyring: Keyring): Promise<Sealed> {
  return seal(engine, ownerKey, utf8(JSON.stringify(keyring)), 'keyring');
}

/** The owner's keyring. A version 1 file has none yet: an empty one. Rejects if the key is wrong. */
export async function openKeyring(engine: CryptoEngine, file: VaultFile, ownerKey: Uint8Array): Promise<Keyring> {
  if (!file.keyring) return { family: [] };
  return JSON.parse(fromUtf8(await unseal(engine, ownerKey, file.keyring, 'keyring'))) as Keyring;
}

/** The name the first family passphrase is given. The owner can rename it. */
export const FIRST_FAMILY_NAME = 'Family';

export async function createVaultFile(
  engine: CryptoEngine,
  plaintext: string,
  passphrases: Record<Role, string>,
  kdf: KdfParams = DEFAULT_KDF,
  addedAt?: string,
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
  const owner = await makeSlot(engine, 'owner', 'owner', passphrases.owner, dataKey, kdf);
  const family = await makeSlot(engine, 'nextOfKin', 'family', passphrases.nextOfKin, dataKey, kdf);
  const keyring: Keyring = {
    family: [{ id: 'family', name: FIRST_FAMILY_NAME, key: toBase64(family.slotKey), addedAt: addedAt ?? new Date().toISOString() }],
  };
  const file: VaultFile = {
    format: 'kinfolio-vault',
    version: 2,
    kdf,
    keySlots: [owner.slot, family.slot],
    keyring: await sealKeyring(engine, owner.slotKey, keyring),
    payload: await seal(engine, dataKey, utf8(plaintext), 'payload'),
  };
  owner.slotKey.fill(0);
  family.slotKey.fill(0);
  return { file, dataKey };
}

export interface OpenedSlot {
  role: Role;
  dataKey: Uint8Array;
  /** Which slot opened. */
  slotId: string;
  /** The slot key, only when asked for (keepSlotKey). The caller must wipe it. */
  slotKey?: Uint8Array;
}

/**
 * Try the passphrase against every slot (or only the one given). Returns the role it unlocks, the
 * data key and which slot it was.
 */
export async function openSlot(
  engine: CryptoEngine,
  file: VaultFile,
  passphrase: string,
  options: { keepSlotKey?: boolean; onlySlot?: string } = {},
): Promise<OpenedSlot> {
  for (const slot of file.keySlots) {
    if (options.onlySlot !== undefined && slotId(slot) !== options.onlySlot) continue;
    const key = await deriveKey(engine, passphrase, fromBase64(slot.salt), file.kdf);
    let kept = false;
    try {
      const dataKey = await unseal(engine, key, slot, `slot:${slot.role}`);
      kept = Boolean(options.keepSlotKey);
      return { role: slot.role, dataKey, slotId: slotId(slot), ...(kept ? { slotKey: key } : {}) };
    } catch {
      // Wrong key for this slot; try the next one.
    } finally {
      if (!kept) key.fill(0);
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

/** The strongest key-derivation settings HeirFolder will run, so a crafted file can't freeze the app. */
const MAX_KDF = { N: 2 ** 20, r: 16, p: 4 };

const isBase64 = (v: unknown, bytes?: number): v is string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(v) || v.length % 4 !== 0) return false;
  return bytes === undefined || fromBase64(v).length === bytes;
};

const isSealed = (v: Record<string, unknown>): boolean =>
  isBase64(v.iv, 12) && isBase64(v.tag, 16) && isBase64(v.ciphertext);

/**
 * Checks that some text is an HeirFolder vault file before it's stored, e.g. one copied over from
 * another device. It can't check the contents (they're encrypted): opening it with a passphrase
 * does that. Returns the vault, or a message saying what's wrong.
 */
export function parseVaultFile(text: string): VaultFile | string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return 'This is not an HeirFolder vault file';
  }
  const v = raw as Record<string, unknown> | null;
  if (typeof v !== 'object' || v === null || v.format !== 'kinfolio-vault') return 'This is not an HeirFolder vault file';
  if (v.version !== 1 && v.version !== 2) return 'This vault was made by a newer version of HeirFolder';
  const version = v.version as 1 | 2;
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
  const isSealedObject = (s: unknown): s is Record<string, unknown> => typeof s === 'object' && s !== null && isSealed(s as Record<string, unknown>);
  if (
    !Array.isArray(slots) ||
    !slots.every((s: unknown) => isSealedObject(s) && isBase64(s.salt, 16)) ||
    !slots.every((s: KeySlot) => s.role === 'owner' || s.role === 'nextOfKin') ||
    slots.filter((s: KeySlot) => s.role === 'owner').length !== 1
  ) {
    return 'This vault file is damaged';
  }
  const family = slots.filter((s: KeySlot) => s.role === 'nextOfKin').length;
  if (version === 1 && slots.length !== 2) return 'This vault file is damaged';
  if (version === 2) {
    const ids = slots.map((s: KeySlot) => s.id);
    if (
      family < 1 || family > MAX_FAMILY_PASSPHRASES ||
      !ids.every((id) => typeof id === 'string' && /^[a-z0-9-]{1,32}$/.test(id)) ||
      new Set(ids).size !== ids.length ||
      slots.some((s: KeySlot) => (s.role === 'owner') !== (s.id === 'owner')) ||
      (v.keyring !== undefined && !isSealedObject(v.keyring))
    ) {
      return 'This vault file is damaged';
    }
  }
  const payload = v.payload as Record<string, unknown> | null;
  if (typeof payload !== 'object' || payload === null || !isSealed(payload)) return 'This vault file is damaged';
  const pickSealed = (s: Record<string, unknown>): Sealed => ({ iv: s.iv as string, tag: s.tag as string, ciphertext: s.ciphertext as string });
  // Rebuild it from the known fields only, so nothing else in the file is ever kept.
  return {
    format: 'kinfolio-vault',
    version,
    kdf: { name: 'scrypt', N: kdf.N as number, r: kdf.r as number, p: kdf.p as number },
    keySlots: (slots as KeySlot[]).map((s) => ({
      ...(version === 2 ? { id: s.id } : {}),
      role: s.role,
      salt: s.salt,
      ...pickSealed(s as unknown as Record<string, unknown>),
    })),
    ...(version === 2 && v.keyring ? { keyring: pickSealed(v.keyring as Record<string, unknown>) } : {}),
    payload: pickSealed(payload),
  };
}
