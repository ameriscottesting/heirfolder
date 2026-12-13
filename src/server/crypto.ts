import * as core from '../core/crypto.js';
import type { KdfParams, VaultFile } from '../core/crypto.js';
import { nodeCrypto } from './node-crypto.js';
import type { Role } from '../shared/types.js';

/** The vault format (src/core/crypto.ts) with Node's crypto plugged in. */

export { DEFAULT_KDF, MIN_PASSPHRASE_LENGTH, WrongPassphraseError } from '../core/crypto.js';
export type { KdfParams, KeySlot, Sealed, VaultFile } from '../core/crypto.js';

export const createVaultFile = (plaintext: string, passphrases: Record<Role, string>, kdf?: KdfParams) =>
  core.createVaultFile(nodeCrypto, plaintext, passphrases, kdf);

export const openSlot = (file: VaultFile, passphrase: string) => core.openSlot(nodeCrypto, file, passphrase);

export const readPayload = (file: VaultFile, dataKey: Uint8Array) => core.readPayload(nodeCrypto, file, dataKey);

export const writePayload = (file: VaultFile, dataKey: Uint8Array, plaintext: string) =>
  core.writePayload(nodeCrypto, file, dataKey, plaintext);
