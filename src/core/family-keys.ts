import { fromBase64, toBase64 } from './bytes.js';
import {
  makeSlot,
  MAX_FAMILY_PASSPHRASES,
  openKeyring,
  openSlot,
  readPayload,
  rewrapSlot,
  sealKeyring,
  seal,
  slotId,
  type CryptoEngine,
  type Keyring,
  type KeyringEntry,
  type VaultFile,
} from './crypto.js';
import { utf8 } from './bytes.js';
import { UNNAMED_FAMILY_NAME, type FamilyPassphraseInfo } from '../shared/family.js';

/**
 * One family passphrase per person.
 *
 * Every passphrase has its own key slot, which wraps the vault's data key (see crypto.ts). The owner
 * also has a keyring, sealed with the owner's own slot key, so family members can't read it. It
 * holds each family member's name and slot key. That's what lets the owner remove someone properly:
 * the vault gets a brand new data key, and the keyring re-wraps it for everyone who stays, without
 * the owner having to know or type their passphrases. The removed person's passphrase opens no
 * newer copy of the vault, and the data key they once unlocked doesn't open it either.
 *
 * A family passphrase set before version 2 has a slot but no keyring entry (HeirFolder never had its
 * key). The owner types it once to "confirm" it, and from then on it's like the others.
 */

/** Something the owner asked for that can't be done. `field` names the form field at fault. */
export class FamilyKeyError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

/** A version 1 file as version 2: the same slots, now with ids. Nothing is re-encrypted. */
export function upgradeFile(file: VaultFile): VaultFile {
  if (file.version === 2) return file;
  return { ...file, version: 2, keySlots: file.keySlots.map((s) => ({ id: slotId(s), ...s })) };
}

const familySlots = (file: VaultFile) => file.keySlots.filter((s) => s.role === 'nextOfKin');

/** The family passphrases, in the order they were added. Needs the owner's slot key. */
export async function listFamily(engine: CryptoEngine, file: VaultFile, ownerKey: Uint8Array): Promise<FamilyPassphraseInfo[]> {
  const keyring = await openKeyring(engine, file, ownerKey);
  return familySlots(file).map((slot) => {
    const entry = keyring.family.find((e) => e.id === slotId(slot));
    return entry
      ? {
        id: entry.id,
        name: entry.name,
        addedAt: entry.addedAt,
        confirmed: true,
        sharedWith: entry.share ? { email: entry.share.email, sharedAt: entry.share.sharedAt } : null,
      }
      : { id: slotId(slot), name: UNNAMED_FAMILY_NAME, addedAt: null, confirmed: false, sharedWith: null };
  });
}

function newId(engine: CryptoEngine, file: VaultFile): string {
  const taken = new Set(file.keySlots.map(slotId));
  for (;;) {
    const id = [...engine.randomBytes(6)].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!taken.has(id)) return id;
  }
}

/** Add a family passphrase for someone. The passphrase must already have been checked. */
export async function addFamily(
  engine: CryptoEngine,
  current: VaultFile,
  dataKey: Uint8Array,
  ownerKey: Uint8Array,
  input: { name: string; passphrase: string; now: string },
): Promise<{ file: VaultFile; added: FamilyPassphraseInfo }> {
  const file = upgradeFile(current);
  if (familySlots(file).length >= MAX_FAMILY_PASSPHRASES) {
    throw new FamilyKeyError(409, `A vault holds up to ${MAX_FAMILY_PASSPHRASES} family passphrases`);
  }
  const keyring = await openKeyring(engine, file, ownerKey);
  const id = newId(engine, file);
  const { slot, slotKey } = await makeSlot(engine, 'nextOfKin', id, input.passphrase, dataKey, file.kdf);
  keyring.family.push({ id, name: input.name, key: toBase64(slotKey), addedAt: input.now });
  slotKey.fill(0);
  return {
    file: { ...file, keySlots: [...file.keySlots, slot], keyring: await sealKeyring(engine, ownerKey, keyring) },
    added: { id, name: input.name, addedAt: input.now, confirmed: true, sharedWith: null },
  };
}

function requireFamilySlot(file: VaultFile, id: string) {
  const slot = familySlots(file).find((s) => slotId(s) === id);
  if (!slot) throw new FamilyKeyError(404, 'That family passphrase does not exist');
  return slot;
}

/** Rename a family passphrase. A version 1 passphrase has to be confirmed first (confirmFamily). */
export async function renameFamily(engine: CryptoEngine, current: VaultFile, ownerKey: Uint8Array, id: string, name: string): Promise<VaultFile> {
  const file = upgradeFile(current);
  requireFamilySlot(file, id);
  const keyring = await openKeyring(engine, file, ownerKey);
  const entry = keyring.family.find((e) => e.id === id);
  if (!entry) throw new FamilyKeyError(409, 'Type this passphrase once to confirm it, then you can name it', 'passphrase');
  entry.name = name;
  return { ...file, keyring: await sealKeyring(engine, ownerKey, keyring) };
}

/** Who a family passphrase's vault is shared with in Drive, with Drive's id for it. */
export async function familyShare(engine: CryptoEngine, file: VaultFile, ownerKey: Uint8Array, id: string): Promise<KeyringEntry['share'] | null> {
  return (await openKeyring(engine, file, ownerKey)).family.find((e) => e.id === id)?.share ?? null;
}

/** Remember (or forget, with null) who a family passphrase's vault is shared with in Drive. */
export async function setFamilyShare(
  engine: CryptoEngine,
  current: VaultFile,
  ownerKey: Uint8Array,
  id: string,
  share: KeyringEntry['share'] | null,
): Promise<VaultFile> {
  const file = upgradeFile(current);
  requireFamilySlot(file, id);
  const keyring = await openKeyring(engine, file, ownerKey);
  const entry = keyring.family.find((e) => e.id === id);
  if (!entry) throw new FamilyKeyError(409, 'Type this family passphrase once to confirm it before sharing');
  if (share) entry.share = share;
  else delete entry.share;
  return { ...file, keyring: await sealKeyring(engine, ownerKey, keyring) };
}

/**
 * Confirm a family passphrase set before version 2: the owner types it, HeirFolder checks that it
 * opens that slot, and keeps its slot key in the keyring, under the name given.
 */
export async function confirmFamily(
  engine: CryptoEngine,
  current: VaultFile,
  ownerKey: Uint8Array,
  input: { id: string; name: string; passphrase: string; now: string },
): Promise<VaultFile> {
  const file = upgradeFile(current);
  requireFamilySlot(file, input.id);
  const keyring = await openKeyring(engine, file, ownerKey);
  if (keyring.family.some((e) => e.id === input.id)) throw new FamilyKeyError(409, 'That passphrase is already confirmed');
  let opened;
  try {
    opened = await openSlot(engine, file, input.passphrase, { keepSlotKey: true, onlySlot: input.id });
  } catch {
    throw new FamilyKeyError(400, 'That is not this family passphrase', 'passphrase');
  }
  opened.dataKey.fill(0);
  keyring.family.push({ id: input.id, name: input.name, key: toBase64(opened.slotKey!), addedAt: input.now });
  opened.slotKey!.fill(0);
  return { ...file, keyring: await sealKeyring(engine, ownerKey, keyring) };
}

/**
 * Remove a family passphrase and re-lock the vault with a new data key, wrapped for the owner and
 * for every family member who stays. Returns the new file and its data key (the caller wipes the old
 * one). Every remaining family passphrase must be confirmed, or it would stop working.
 */
export async function removeFamily(
  engine: CryptoEngine,
  current: VaultFile,
  dataKey: Uint8Array,
  ownerKey: Uint8Array,
  id: string,
): Promise<{ file: VaultFile; dataKey: Uint8Array }> {
  const file = upgradeFile(current);
  requireFamilySlot(file, id);
  if (familySlots(file).length <= 1) {
    throw new FamilyKeyError(409, 'Your family needs at least one passphrase. Add another before removing this one.');
  }
  const keyring = await openKeyring(engine, file, ownerKey);
  const unconfirmed = familySlots(file).filter((s) => slotId(s) !== id && !keyring.family.some((e) => e.id === slotId(s)));
  if (unconfirmed.length) {
    throw new FamilyKeyError(409, `Confirm the "${UNNAMED_FAMILY_NAME}" first by typing it once, so it keeps working after this one is removed`);
  }
  const plaintext = await readPayload(engine, file, dataKey);
  const nextKey = engine.randomBytes(32);
  const next: Keyring = { family: keyring.family.filter((e) => e.id !== id) };
  const keySlots = [];
  for (const slot of file.keySlots) {
    const sid = slotId(slot);
    if (sid === id) continue;
    if (slot.role === 'owner') {
      keySlots.push(await rewrapSlot(engine, slot, ownerKey, nextKey));
    } else {
      const key = fromBase64(next.family.find((e) => e.id === sid)!.key);
      keySlots.push(await rewrapSlot(engine, slot, key, nextKey));
      key.fill(0);
    }
  }
  return {
    file: {
      ...file,
      keySlots,
      keyring: await sealKeyring(engine, ownerKey, next),
      payload: await seal(engine, nextKey, utf8(plaintext), 'payload'),
    },
    dataKey: nextKey,
  };
}
