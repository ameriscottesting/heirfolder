import { DEFAULT_KDF, openSlot, parseVaultFile, WrongPassphraseError, type CryptoEngine, type KdfParams, type VaultFile } from './crypto.js';
import type { Storage } from './storage.js';
import { DEMO_PASSPHRASES } from './demo-data.js';
import { VaultStore } from './vault-store.js';
import {
  confirmsName,
  MAX_PROFILE_NAME_LENGTH,
  profileSlug,
  validateNewProfile,
  validateProfileName,
  type DeleteProfileInput,
  type ImportVaultInput,
  type NewProfileInput,
  type ProfileInfo,
} from '../shared/profiles.js';
import type { FieldErrors } from '../shared/validation.js';
import type { Role, VaultData } from '../shared/types.js';

/**
 * Profiles: one encrypted vault per person, listed in a small registry file.
 *
 *   data/
 *     profiles.json                 { "version": 1, "profiles": [{ "id", "name", "file" }] }
 *     demo.kinfolio.json            each vault is encrypted on its own (AES-256-GCM),
 *     eric-ouellette.kinfolio.json  with its own owner and family passphrases
 *
 * The registry holds only display names and file names, never anything secret: the names
 * are shown on the launch screen before anyone signs in. The whole data folder is ignored
 * by Git, and CI fails if a registry or vault file is ever committed.
 *
 * Files are read and written through a Storage (the data folder on the desktop), and encryption
 * goes through a CryptoEngine, so the same registry can run on a phone.
 */

export const REGISTRY_FILE = 'profiles.json';
/** The single vault file used before profiles existed. Adopted automatically on first start. */
export const LEGACY_VAULT_FILE = 'vault.kinfolio.json';
export const DEMO_PROFILE = { id: 'demo', name: 'Demo' } as const;

const FILE_NAME = /^[a-z0-9][a-z0-9-]*\.kinfolio\.json$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;

interface ProfileEntry extends ProfileInfo {
  /** The vault's file name, relative to the data folder. */
  file: string;
}

interface RegistryFile {
  version: 1;
  profiles: ProfileEntry[];
}

export class ProfileValidationError extends Error {
  constructor(readonly fields: FieldErrors) {
    super('Some fields need attention');
  }
}

export class TooManyProfilesError extends Error {}

export class ProfileNotFoundError extends Error {
  constructor() {
    super('That profile does not exist');
  }
}

export interface ProfileRegistryOptions {
  kdf?: KdfParams;
  /** A guard against filling the disk from the (unauthenticated) launch screen. */
  maxProfiles?: number;
  idleTimeoutMs?: number;
}

/** Where a profile's vault is kept. */
export interface ProfileFile {
  id: string;
  name: string;
  /** The vault's file name in storage. */
  file: string;
}

export class ProfileRegistry {
  private readonly stores = new Map<string, VaultStore>();
  private readonly kdf: KdfParams;
  /**
   * Changes to the profile list run one at a time. Each one reads the list, does slow work
   * (encrypting a new vault) and writes the list back; two at once would lose one of them.
   */
  private changing: Promise<unknown> = Promise.resolve();
  readonly maxProfiles: number;
  /** Called after any profile's vault is saved. */
  onSaved: ((profileId: string) => void) | null = null;

  constructor(
    private readonly storage: Storage,
    private readonly engine: CryptoEngine,
    private readonly options: ProfileRegistryOptions = {},
  ) {
    this.kdf = options.kdf ?? DEFAULT_KDF;
    this.maxProfiles = options.maxProfiles ?? 20;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.changing.then(work);
    this.changing = run.catch(() => undefined);
    return run;
  }

  /**
   * Read the registry from disk every time, so a profile added from the command line
   * (npm run vault:new) shows up without restarting the server. It's a tiny file.
   */
  private async load(): Promise<ProfileEntry[]> {
    const text = await this.storage.read(REGISTRY_FILE);
    if (text === null) return this.adoptLegacyVault();
    const parsed = JSON.parse(text) as RegistryFile;
    if (parsed.version !== 1 || !Array.isArray(parsed.profiles)) {
      throw new Error(`${REGISTRY_FILE} is not an HeirFolder profile list`);
    }
    // Never trust file names from disk blindly: they must stay inside the data folder.
    return parsed.profiles.filter((p) => ID.test(p.id) && FILE_NAME.test(p.file) && typeof p.name === 'string');
  }

  private async save(profiles: ProfileEntry[]): Promise<void> {
    const body: RegistryFile = { version: 1, profiles };
    await this.storage.write(REGISTRY_FILE, JSON.stringify(body, null, 2));
  }

  /**
   * Before profiles, HeirFolder kept one vault at data/vault.kinfolio.json. If that's all there is,
   * list it as a profile without moving it. If the demo passphrase opens it, it's the demo vault,
   * so it's called "Demo"; otherwise it's someone's own vault and gets a neutral name.
   */
  private async adoptLegacyVault(): Promise<ProfileEntry[]> {
    const legacy = await this.storage.read(LEGACY_VAULT_FILE);
    if (legacy === null) return [];
    let isDemo = false;
    try {
      const { dataKey } = await openSlot(this.engine, JSON.parse(legacy) as VaultFile, DEMO_PASSPHRASES.owner);
      dataKey.fill(0);
      isDemo = true;
    } catch {
      // Not the demo passphrase, so it's a real vault.
    }
    const entry = isDemo
      ? { ...DEMO_PROFILE, file: LEGACY_VAULT_FILE }
      : { id: 'my-vault', name: 'My vault', file: LEGACY_VAULT_FILE };
    await this.save([entry]);
    return [entry];
  }

  async list(): Promise<ProfileInfo[]> {
    return (await this.load()).map(({ id, name }) => ({ id, name }));
  }

  async get(id: string): Promise<ProfileInfo | undefined> {
    const entry = (await this.load()).find((p) => p.id === id);
    return entry && { id: entry.id, name: entry.name };
  }

  /** The vault for a profile. One store per profile, kept for the life of the server. */
  async store(id: string): Promise<VaultStore | undefined> {
    const cached = this.stores.get(id);
    if (cached) return cached;
    const entry = (await this.load()).find((p) => p.id === id);
    if (!entry) return undefined;
    // Two requests may have looked it up at the same time: keep the first store made.
    const raced = this.stores.get(id);
    if (raced) return raced;
    const store = new VaultStore(this.storage, this.engine, entry.file, this.options.idleTimeoutMs);
    store.onSaved = () => this.onSaved?.(id);
    this.stores.set(id, store);
    return store;
  }

  /** A profile's id, name and vault file name, or undefined if there's no such profile. */
  async file(id: string): Promise<ProfileFile | undefined> {
    const entry = (await this.load()).find((p) => p.id === id);
    return entry && { id: entry.id, name: entry.name, file: entry.file };
  }

  /**
   * Add a profile holding a vault file the owner already has, e.g. the Google Drive copy kept when a
   * sync conflict is settled with "keep both". Unlike importVault this asks for no passphrase: it's
   * only called for a signed-in owner. The name is made unique by adding a number if needed.
   */
  adopt(name: string, vault: string): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      const parsed = parseVaultFile(vault);
      if (typeof parsed === 'string') throw new Error(parsed);
      const profiles = await this.load();
      if (profiles.length >= this.maxProfiles) {
        throw new TooManyProfilesError(`HeirFolder holds up to ${this.maxProfiles} profiles`);
      }
      const names = new Set(profiles.map((p) => p.name.toLowerCase()));
      const max = MAX_PROFILE_NAME_LENGTH;
      let unique = name.slice(0, max);
      for (let n = 2; names.has(unique.toLowerCase()); n++) unique = `${name.slice(0, max - 6)} (${n})`;
      const taken = new Set(profiles.map((p) => p.id));
      let id = profileSlug(unique, taken);
      while (await this.storage.exists(`${id}.kinfolio.json`)) {
        taken.add(id);
        id = profileSlug(unique, taken);
      }
      const entry: ProfileEntry = { id, name: unique, file: `${id}.kinfolio.json` };
      await this.storage.write(entry.file, JSON.stringify(parsed, null, 2));
      await this.save([...profiles, entry]);
      return { id, name: unique };
    });
  }

  /** Which profile and role a session token belongs to, if any. */
  findSession(token: string | undefined): { profileId: string; store: VaultStore; role: Role } | null {
    if (!token) return null;
    for (const [profileId, store] of this.stores) {
      const role = store.touch(token);
      if (role) return { profileId, store, role };
    }
    return null;
  }

  signOut(token: string | undefined): void {
    if (!token) return;
    for (const store of this.stores.values()) store.signOut(token);
  }

  /** Create a new profile with an empty vault. Throws ProfileValidationError or TooManyProfilesError. */
  create(input: NewProfileInput, data: VaultData): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      const profiles = await this.load();
      const errors = validateNewProfile(input as unknown as Record<string, unknown>, profiles.map((p) => p.name));
      if (Object.keys(errors).length) throw new ProfileValidationError(errors);
      if (profiles.length >= this.maxProfiles) {
        throw new TooManyProfilesError(`HeirFolder holds up to ${this.maxProfiles} profiles`);
      }
      const name = input.name.trim();
      const taken = new Set(profiles.map((p) => p.id));
      // Never reuse a file that's already on disk (say, a vault left behind by hand).
      let id = profileSlug(name, taken);
      while (await this.storage.exists(`${id}.kinfolio.json`)) {
        taken.add(id);
        id = profileSlug(name, taken);
      }
      const entry: ProfileEntry = { id, name, file: `${id}.kinfolio.json` };
      await VaultStore.create(
        this.storage,
        this.engine,
        entry.file,
        data,
        { owner: input.ownerPassphrase, nextOfKin: input.familyPassphrase },
        this.kdf,
      );
      await this.save([...profiles, entry]);
      return { id, name };
    });
  }

  /**
   * Add a profile from a vault file made elsewhere, e.g. copied from the PC to a phone. The file is
   * checked for shape and must open with the passphrase given (either one), so a wrong or damaged
   * file is refused here rather than at sign-in. The vault is stored exactly as it came: same data,
   * same passphrases. Throws ProfileValidationError or TooManyProfilesError.
   */
  importVault(input: Partial<Record<keyof ImportVaultInput, unknown>>): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      const profiles = await this.load();
      const errors: FieldErrors = {};
      const nameError = validateProfileName(input.name, profiles.map((p) => p.name));
      if (nameError) errors.name = nameError;
      const parsed = typeof input.vault === 'string' && input.vault !== '' ? parseVaultFile(input.vault) : 'Choose a vault file';
      if (typeof parsed === 'string') errors.vault = parsed;
      const passphrase = typeof input.passphrase === 'string' ? input.passphrase : '';
      if (!passphrase) errors.passphrase = 'Enter a passphrase for this vault';
      else if (typeof parsed !== 'string') {
        try {
          const { dataKey } = await openSlot(this.engine, parsed, passphrase);
          dataKey.fill(0);
        } catch (err) {
          if (!(err instanceof WrongPassphraseError)) throw err;
          errors.passphrase = 'That passphrase does not open this vault';
        }
      }
      if (Object.keys(errors).length || typeof parsed === 'string') throw new ProfileValidationError(errors);
      if (profiles.length >= this.maxProfiles) {
        throw new TooManyProfilesError(`HeirFolder holds up to ${this.maxProfiles} profiles`);
      }
      const name = (input.name as string).trim();
      const taken = new Set(profiles.map((p) => p.id));
      let id = profileSlug(name, taken);
      while (await this.storage.exists(`${id}.kinfolio.json`)) {
        taken.add(id);
        id = profileSlug(name, taken);
      }
      const entry: ProfileEntry = { id, name, file: `${id}.kinfolio.json` };
      await this.storage.write(entry.file, JSON.stringify(parsed, null, 2));
      await this.save([...profiles, entry]);
      return { id, name };
    });
  }

  /**
   * Change the name on a profile's tile. Its id and vault file stay the same, so nothing
   * else moves and sessions carry on. Throws ProfileValidationError or ProfileNotFoundError.
   */
  rename(id: string, newName: unknown): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      const profiles = await this.load();
      const entry = profiles.find((p) => p.id === id);
      if (!entry) throw new ProfileNotFoundError();
      const error = validateProfileName(newName, profiles.filter((p) => p.id !== id).map((p) => p.name));
      if (error) throw new ProfileValidationError({ name: error });
      entry.name = (newName as string).trim();
      await this.save(profiles);
      return { id: entry.id, name: entry.name };
    });
  }

  /**
   * Delete a profile and its vault file, for good. Needs the owner passphrase (the family one is
   * refused) and the profile's name typed out. Every session on the profile ends.
   * Throws ProfileValidationError (with field errors) or ProfileNotFoundError.
   */
  delete(id: string, input: Partial<Record<keyof DeleteProfileInput, unknown>>): Promise<void> {
    return this.exclusive(async () => {
      const profiles = await this.load();
      const entry = profiles.find((p) => p.id === id);
      const store = await this.store(id);
      if (!entry || !store) throw new ProfileNotFoundError();
      const errors: FieldErrors = {};
      if (!confirmsName(input.confirmName, entry.name)) errors.confirmName = `Type ${entry.name} to confirm`;
      const passphrase = typeof input.ownerPassphrase === 'string' ? input.ownerPassphrase : '';
      if (!passphrase) errors.ownerPassphrase = 'Enter your passphrase';
      else {
        try {
          if ((await store.roleFor(passphrase)) !== 'owner') errors.ownerPassphrase = 'Only the owner passphrase can delete a profile';
        } catch (err) {
          if (!(err instanceof WrongPassphraseError)) throw err;
          errors.ownerPassphrase = 'That passphrase is not correct';
        }
      }
      if (Object.keys(errors).length) throw new ProfileValidationError(errors);

      store.close();
      this.stores.delete(id);
      // Take it off the list first: a crash in between then leaves an unlisted file, never a tile
      // that opens nothing.
      await this.save(profiles.filter((p) => p.id !== id));
      await this.storage.remove(entry.file);
    });
  }

  /**
   * Write (or rewrite) the demo profile with fresh sample data. Used by `npm run vault:demo`
   * and at the start of every test run. Other profiles are left alone.
   */
  writeDemo(data: VaultData, passphrases: Record<Role, string>): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      const profiles = await this.load();
      const existing = profiles.find((p) => p.id === DEMO_PROFILE.id);
      const entry = existing ?? { ...DEMO_PROFILE, file: `${DEMO_PROFILE.id}.kinfolio.json` };
      await VaultStore.create(this.storage, this.engine, entry.file, data, passphrases, this.kdf);
      this.stores.delete(entry.id);
      // The demo tile goes first so it's easy to find.
      if (!existing) await this.save([entry, ...profiles]);
      return { id: entry.id, name: entry.name };
    });
  }
}
