import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DEFAULT_KDF, openSlot, WrongPassphraseError, type KdfParams, type VaultFile } from './crypto.js';
import { DEMO_PASSPHRASES } from './demo-data.js';
import { VaultStore } from './vault-store.js';
import {
  confirmsName,
  profileSlug,
  validateNewProfile,
  validateProfileName,
  type DeleteProfileInput,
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

export class ProfileRegistry {
  readonly dir: string;
  private readonly stores = new Map<string, VaultStore>();
  private readonly kdf: KdfParams;
  readonly maxProfiles: number;

  constructor(dataDir: string, private readonly options: ProfileRegistryOptions = {}) {
    this.dir = resolve(dataDir);
    this.kdf = options.kdf ?? DEFAULT_KDF;
    this.maxProfiles = options.maxProfiles ?? 20;
  }

  private get registryPath(): string {
    return join(this.dir, REGISTRY_FILE);
  }

  /**
   * Read the registry from disk every time, so a profile added from the command line
   * (npm run vault:new) shows up without restarting the server. It's a tiny file.
   */
  private load(): ProfileEntry[] {
    if (!existsSync(this.registryPath)) return this.adoptLegacyVault();
    const parsed = JSON.parse(readFileSync(this.registryPath, 'utf8')) as RegistryFile;
    if (parsed.version !== 1 || !Array.isArray(parsed.profiles)) {
      throw new Error(`${this.registryPath} is not a Kinfolio profile list`);
    }
    // Never trust file names from disk blindly: they must stay inside the data folder.
    return parsed.profiles.filter((p) => ID.test(p.id) && FILE_NAME.test(p.file) && typeof p.name === 'string');
  }

  private save(profiles: ProfileEntry[]): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.registryPath}.tmp`;
    const body: RegistryFile = { version: 1, profiles };
    writeFileSync(tmp, JSON.stringify(body, null, 2), { mode: 0o600 });
    renameSync(tmp, this.registryPath);
  }

  /**
   * Before profiles, Kinfolio kept one vault at data/vault.kinfolio.json. If that's all there is,
   * list it as a profile without moving it. If the demo passphrase opens it, it's the demo vault,
   * so it's called "Demo"; otherwise it's someone's own vault and gets a neutral name.
   */
  private adoptLegacyVault(): ProfileEntry[] {
    const legacy = join(this.dir, LEGACY_VAULT_FILE);
    if (!existsSync(legacy)) return [];
    let isDemo = false;
    try {
      openSlot(JSON.parse(readFileSync(legacy, 'utf8')) as VaultFile, DEMO_PASSPHRASES.owner);
      isDemo = true;
    } catch {
      // Not the demo passphrase, so it's a real vault.
    }
    const entry = isDemo
      ? { ...DEMO_PROFILE, file: LEGACY_VAULT_FILE }
      : { id: 'my-vault', name: 'My vault', file: LEGACY_VAULT_FILE };
    this.save([entry]);
    return [entry];
  }

  list(): ProfileInfo[] {
    return this.load().map(({ id, name }) => ({ id, name }));
  }

  get(id: string): ProfileInfo | undefined {
    const entry = this.load().find((p) => p.id === id);
    return entry && { id: entry.id, name: entry.name };
  }

  /** The vault for a profile. One store per profile, kept for the life of the server. */
  store(id: string): VaultStore | undefined {
    const cached = this.stores.get(id);
    if (cached) return cached;
    const entry = this.load().find((p) => p.id === id);
    if (!entry) return undefined;
    const store = new VaultStore(join(this.dir, entry.file), this.options.idleTimeoutMs);
    this.stores.set(id, store);
    return store;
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
  create(input: NewProfileInput, data: VaultData): ProfileInfo {
    const profiles = this.load();
    const errors = validateNewProfile(input as unknown as Record<string, unknown>, profiles.map((p) => p.name));
    if (Object.keys(errors).length) throw new ProfileValidationError(errors);
    if (profiles.length >= this.maxProfiles) {
      throw new TooManyProfilesError(`Kinfolio holds up to ${this.maxProfiles} profiles`);
    }
    const name = input.name.trim();
    const taken = new Set(profiles.map((p) => p.id));
    // Never reuse a file that's already on disk (say, a vault left behind by hand).
    let id = profileSlug(name, taken);
    while (existsSync(join(this.dir, `${id}.kinfolio.json`))) {
      taken.add(id);
      id = profileSlug(name, taken);
    }
    const entry: ProfileEntry = { id, name, file: `${id}.kinfolio.json` };
    mkdirSync(this.dir, { recursive: true });
    VaultStore.create(
      join(this.dir, entry.file),
      data,
      { owner: input.ownerPassphrase, nextOfKin: input.familyPassphrase },
      this.kdf,
    );
    this.save([...profiles, entry]);
    return { id, name };
  }

  /**
   * Change the name on a profile's tile. Its id and vault file stay the same, so nothing
   * else moves and sessions carry on. Throws ProfileValidationError or ProfileNotFoundError.
   */
  rename(id: string, newName: unknown): ProfileInfo {
    const profiles = this.load();
    const entry = profiles.find((p) => p.id === id);
    if (!entry) throw new ProfileNotFoundError();
    const error = validateProfileName(newName, profiles.filter((p) => p.id !== id).map((p) => p.name));
    if (error) throw new ProfileValidationError({ name: error });
    entry.name = (newName as string).trim();
    this.save(profiles);
    return { id: entry.id, name: entry.name };
  }

  /**
   * Delete a profile and its vault file, for good. Needs the owner passphrase (the family one is
   * refused) and the profile's name typed out. Every session on the profile ends.
   * Throws ProfileValidationError (with field errors) or ProfileNotFoundError.
   */
  delete(id: string, input: Partial<Record<keyof DeleteProfileInput, unknown>>): void {
    const profiles = this.load();
    const entry = profiles.find((p) => p.id === id);
    const store = this.store(id);
    if (!entry || !store) throw new ProfileNotFoundError();
    const errors: FieldErrors = {};
    if (!confirmsName(input.confirmName, entry.name)) errors.confirmName = `Type ${entry.name} to confirm`;
    const passphrase = typeof input.ownerPassphrase === 'string' ? input.ownerPassphrase : '';
    if (!passphrase) errors.ownerPassphrase = 'Enter your passphrase';
    else {
      try {
        if (store.roleFor(passphrase) !== 'owner') errors.ownerPassphrase = 'Only the owner passphrase can delete a profile';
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
    this.save(profiles.filter((p) => p.id !== id));
    rmSync(join(this.dir, entry.file), { force: true });
    rmSync(join(this.dir, `${entry.file}.tmp`), { force: true });
  }

  /**
   * Write (or rewrite) the demo profile with fresh sample data. Used by `npm run vault:demo`
   * and at the start of every test run. Other profiles are left alone.
   */
  writeDemo(data: VaultData, passphrases: Record<Role, string>): ProfileInfo {
    const profiles = this.load();
    const existing = profiles.find((p) => p.id === DEMO_PROFILE.id);
    const entry = existing ?? { ...DEMO_PROFILE, file: `${DEMO_PROFILE.id}.kinfolio.json` };
    mkdirSync(this.dir, { recursive: true });
    VaultStore.create(join(this.dir, entry.file), data, passphrases, this.kdf);
    this.stores.delete(entry.id);
    // The demo tile goes first so it's easy to find.
    if (!existing) this.save([entry, ...profiles]);
    return { id: entry.id, name: entry.name };
  }
}
