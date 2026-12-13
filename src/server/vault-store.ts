import { basename, dirname } from 'node:path';
import { DEFAULT_KDF, type KdfParams } from '../core/crypto.js';
import { VaultStore } from '../core/vault-store.js';
import { nodeCrypto } from './node-crypto.js';
import { FolderStorage } from './node-storage.js';
import type { Role, VaultData } from '../shared/types.js';

/** Vault stores for a vault file on disk, given by its path. */

export function vaultAt(path: string, idleTimeoutMs?: number): VaultStore {
  return new VaultStore(new FolderStorage(dirname(path)), nodeCrypto, basename(path), idleTimeoutMs);
}

export function createVaultAt(path: string, data: VaultData, passphrases: Record<Role, string>, kdf: KdfParams = DEFAULT_KDF): Promise<void> {
  return VaultStore.create(new FolderStorage(dirname(path)), nodeCrypto, basename(path), data, passphrases, kdf);
}
