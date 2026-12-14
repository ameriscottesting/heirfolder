import { ProfileRegistry as CoreProfileRegistry, type ProfileRegistryOptions } from '../core/profiles.js';
import { nodeCrypto } from './node-crypto.js';
import { FolderStorage } from './node-storage.js';

/** The profile registry (src/core/profiles.ts) kept in a data folder on disk. */

export {
  DEMO_PROFILE,
  LEGACY_VAULT_FILE,
  ProfileNotFoundError,
  ProfileValidationError,
  REGISTRY_FILE,
  TooManyProfilesError,
  type ProfileRegistryOptions,
} from '../core/profiles.js';

export class ProfileRegistry extends CoreProfileRegistry {
  readonly dir: string;

  constructor(dataDir: string, options: ProfileRegistryOptions = {}) {
    const storage = new FolderStorage(dataDir);
    super(storage, nodeCrypto, options);
    this.dir = storage.dir;
  }
}
