import { toBase64Url } from './bytes.js';
import {
  createVaultFile,
  DEFAULT_KDF,
  openSlot,
  readPayload,
  writePayload,
  type CryptoEngine,
  type KdfParams,
  type KeyringEntry,
  type VaultFile,
} from './crypto.js';
import { addFamily, confirmFamily, FamilyKeyError, familyShare, listFamily, removeFamily, renameFamily, setFamilyShare } from './family-keys.js';
import type { Storage } from './storage.js';
import type { Role, VaultData } from '../shared/types.js';
import { MIN_PASSPHRASE_LENGTH } from '../shared/profiles.js';
import { validateFamilyName, type FamilyPassphraseInfo } from '../shared/family.js';

interface Session {
  role: Role;
  /** Which passphrase opened it. */
  slotId: string;
  lastSeen: number;
}

/**
 * Owns one encrypted vault file and the in-memory decrypted copy.
 * Data is only held in memory while at least one session is signed in.
 */
export class VaultStore {
  private file: VaultFile | null = null;
  private dataKey: Uint8Array | null = null;
  private data: VaultData | null = null;
  /** The owner's slot key, kept only while the owner is signed in: it opens the family keyring. */
  private ownerKey: Uint8Array | null = null;
  private readonly sessions = new Map<string, Session>();
  /** Saves run one at a time, in order, so two quick edits can't overwrite each other. */
  private saving: Promise<unknown> = Promise.resolve();
  /** Called after every save, e.g. to copy the new version to Google Drive. */
  onSaved: (() => void) | null = null;

  constructor(
    private readonly storage: Storage,
    private readonly engine: CryptoEngine,
    /** The vault's file name in storage. */
    readonly fileName: string,
    private readonly idleTimeoutMs = 15 * 60 * 1000,
  ) {}

  exists(): Promise<boolean> {
    return this.storage.exists(this.fileName);
  }

  private async load(): Promise<VaultFile> {
    if (!this.file) {
      const text = await this.storage.read(this.fileName);
      if (text === null) throw new Error(`No vault found at ${this.fileName}. Run "npm run vault:demo" first.`);
      this.file = JSON.parse(text) as VaultFile;
    }
    return this.file;
  }

  /** Rejects with WrongPassphraseError if the passphrase opens no slot. Returns a session token. */
  async signIn(passphrase: string): Promise<{ token: string; role: Role }> {
    const file = await this.load();
    const { role, dataKey, slotId, slotKey } = await openSlot(this.engine, file, passphrase, { keepSlotKey: true });
    if (role === 'owner' && !this.ownerKey) this.ownerKey = slotKey!;
    else slotKey!.fill(0);
    if (!this.data) {
      const data = JSON.parse(await readPayload(this.engine, file, dataKey)) as VaultData;
      // Another sign-in may have finished while this one was decrypting.
      if (!this.data) {
        this.dataKey = dataKey;
        this.data = data;
      }
    }
    if (this.dataKey !== dataKey) dataKey.fill(0);
    const token = toBase64Url(this.engine.randomBytes(32));
    this.sessions.set(token, { role, slotId, lastSeen: Date.now() });
    return { token, role };
  }

  /** Returns the session's role, or null if the token is unknown or has been idle too long. */
  touch(token: string | undefined): Role | null {
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (Date.now() - session.lastSeen > this.idleTimeoutMs) {
      this.signOut(token);
      return null;
    }
    session.lastSeen = Date.now();
    return session.role;
  }

  signOut(token: string): void {
    this.sessions.delete(token);
    if (![...this.sessions.values()].some((s) => s.role === 'owner')) {
      this.ownerKey?.fill(0);
      this.ownerKey = null;
    }
    if (this.sessions.size === 0) {
      // Last person out: drop the decrypted data and key from memory.
      this.data = null;
      this.dataKey?.fill(0);
      this.dataKey = null;
    }
  }

  /**
   * Which role a passphrase opens, without starting a session. Used to re-check the owner's
   * passphrase before something that can't be undone. Rejects with WrongPassphraseError.
   */
  async roleFor(passphrase: string): Promise<Role> {
    const { role, dataKey } = await openSlot(this.engine, await this.load(), passphrase);
    if (dataKey !== this.dataKey) dataKey.fill(0);
    return role;
  }

  /** End every session and forget the decrypted data, e.g. before the vault file is deleted. */
  close(): void {
    for (const token of [...this.sessions.keys()]) this.signOut(token);
    this.file = null;
  }

  read(): VaultData {
    if (!this.data) throw new Error('Vault is locked');
    return this.data;
  }

  /**
   * Apply a change and persist it, re-encrypted, with an atomic replace. The change runs on a copy,
   * so if it throws (or saving fails) nothing changes in memory or in storage.
   */
  update<T>(change: (data: VaultData) => T): Promise<T> {
    const run = this.saving.then(async () => {
      if (!this.data || !this.dataKey) throw new Error('Vault is locked');
      const draft = structuredClone(this.data);
      const result = change(draft);
      const next = await writePayload(this.engine, await this.load(), this.dataKey, JSON.stringify(draft));
      await this.storage.write(this.fileName, JSON.stringify(next, null, 2));
      this.file = next;
      // Signed out while saving? The file is saved; don't bring the decrypted data back.
      if (this.data) this.data = draft;
      this.onSaved?.();
      return result;
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  /**
   * Open another copy of this vault (say, the one in Google Drive) with the key that's unlocked now.
   * Null if that copy is a different vault. Throws if nobody is signed in.
   */
  async openCopy(text: string): Promise<VaultData | null> {
    if (!this.dataKey) throw new Error('Vault is locked');
    try {
      return JSON.parse(await readPayload(this.engine, JSON.parse(text) as VaultFile, this.dataKey)) as VaultData;
    } catch {
      return null;
    }
  }

  /**
   * Replace the vault file with another copy of the same vault, e.g. a newer one from Google Drive.
   * Runs in the save queue, after any save already under way. `stillCurrent` is shown the file as it
   * is now and may refuse (say, because it changed since the copy was fetched), and then nothing is
   * replaced.
   *
   * If people are signed in, the new copy must open with the key they unlocked: their screens then
   * show the new data straight away. If it doesn't (a different vault), it's refused.
   */
  replaceFile(text: string, stillCurrent: (current: string | null) => boolean | Promise<boolean> = () => true): Promise<'replaced' | 'changed' | 'other-vault'> {
    const run = this.saving.then(async () => {
      if (!(await stillCurrent(await this.storage.read(this.fileName)))) return 'changed' as const;
      const next = JSON.parse(text) as VaultFile;
      let data: VaultData | null = null;
      if (this.data && this.dataKey) {
        try {
          data = JSON.parse(await readPayload(this.engine, next, this.dataKey)) as VaultData;
        } catch {
          return 'other-vault' as const;
        }
      }
      await this.storage.write(this.fileName, text);
      this.file = next;
      if (data && this.data) this.data = data;
      return 'replaced' as const;
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  /** The family passphrases. Needs the owner signed in. */
  async familyPassphrases(): Promise<FamilyPassphraseInfo[]> {
    if (!this.ownerKey) throw new Error('Vault is locked');
    return listFamily(this.engine, await this.load(), this.ownerKey);
  }

  /**
   * Change the vault file's key slots or keyring (not its data), in the save queue. `change` may
   * return a new data key, which then replaces the old one in memory.
   */
  private changeKeys<T>(
    change: (file: VaultFile, dataKey: Uint8Array, ownerKey: Uint8Array) => Promise<{ file: VaultFile; dataKey?: Uint8Array; result: T }>,
  ): Promise<T> {
    const run = this.saving.then(async () => {
      if (!this.data || !this.dataKey || !this.ownerKey) throw new Error('Vault is locked');
      const { file, dataKey, result } = await change(await this.load(), this.dataKey, this.ownerKey);
      await this.storage.write(this.fileName, JSON.stringify(file, null, 2));
      this.file = file;
      if (dataKey) {
        this.dataKey.fill(0);
        this.dataKey = dataKey;
      }
      this.onSaved?.();
      return result;
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  /** Checks a new family passphrase: long enough, and not one that already opens this vault. */
  private async checkNewPassphrase(passphrase: unknown): Promise<string> {
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new FamilyKeyError(400, `Use at least ${MIN_PASSPHRASE_LENGTH} characters`, 'passphrase');
    }
    try {
      const { dataKey } = await openSlot(this.engine, await this.load(), passphrase);
      if (dataKey !== this.dataKey) dataKey.fill(0);
    } catch {
      return passphrase;
    }
    throw new FamilyKeyError(400, 'That passphrase already opens this vault. Choose a different one for each person.', 'passphrase');
  }

  private async checkName(name: unknown, exceptId?: string): Promise<string> {
    const others = (await this.familyPassphrases()).filter((p) => p.id !== exceptId && p.confirmed).map((p) => p.name);
    const error = validateFamilyName(name, others);
    if (error) throw new FamilyKeyError(400, error, 'name');
    return (name as string).trim();
  }

  /** Add a family passphrase for one person. Throws FamilyKeyError for a bad name or passphrase. */
  async addFamilyPassphrase(input: { name: unknown; passphrase: unknown }, now = new Date()): Promise<FamilyPassphraseInfo> {
    const name = await this.checkName(input.name);
    const passphrase = await this.checkNewPassphrase(input.passphrase);
    return this.changeKeys(async (file, dataKey, ownerKey) => {
      const { file: next, added } = await addFamily(this.engine, file, dataKey, ownerKey, { name, passphrase, now: now.toISOString() });
      return { file: next, result: added };
    });
  }

  /**
   * Rename a family passphrase. One set before HeirFolder kept one per person also needs its
   * passphrase typed once, to confirm it.
   */
  async updateFamilyPassphrase(id: string, input: { name: unknown; passphrase?: unknown }, now = new Date()): Promise<FamilyPassphraseInfo> {
    const current = (await this.familyPassphrases()).find((p) => p.id === id);
    if (!current) throw new FamilyKeyError(404, 'That family passphrase does not exist');
    const name = await this.checkName(input.name, id);
    if (!current.confirmed && (typeof input.passphrase !== 'string' || input.passphrase === '')) {
      throw new FamilyKeyError(400, 'Type this family passphrase once to confirm it', 'passphrase');
    }
    await this.changeKeys(async (file, _dataKey, ownerKey) => ({
      file: current.confirmed
        ? await renameFamily(this.engine, file, ownerKey, id, name)
        : await confirmFamily(this.engine, file, ownerKey, { id, name, passphrase: input.passphrase as string, now: now.toISOString() }),
      result: undefined,
    }));
    return (await this.familyPassphrases()).find((p) => p.id === id)!;
  }

  /**
   * Remove a family passphrase. The vault is re-locked with a new data key, so it no longer opens
   * with that passphrase, and anyone signed in with it is signed out.
   */
  async removeFamilyPassphrase(id: string): Promise<void> {
    await this.changeKeys(async (file, dataKey, ownerKey) => ({ ...(await removeFamily(this.engine, file, dataKey, ownerKey, id)), result: undefined }));
    for (const [token, session] of this.sessions) if (session.slotId === id) this.signOut(token);
  }

  /** Who a family passphrase's vault is shared with in Drive, with Drive's id for it. Owner only. */
  async familyShare(id: string): Promise<KeyringEntry['share'] | null> {
    if (!this.ownerKey) throw new Error('Vault is locked');
    return familyShare(this.engine, await this.load(), this.ownerKey, id);
  }

  /** Remember (or forget, with null) who a family passphrase's vault is shared with. Owner only. */
  async setFamilyShare(id: string, share: KeyringEntry['share'] | null): Promise<FamilyPassphraseInfo> {
    await this.changeKeys(async (file, _dataKey, ownerKey) => ({ file: await setFamilyShare(this.engine, file, ownerKey, id, share), result: undefined }));
    return (await this.familyPassphrases()).find((p) => p.id === id)!;
  }

  static async create(
    storage: Storage,
    engine: CryptoEngine,
    fileName: string,
    data: VaultData,
    passphrases: Record<Role, string>,
    kdf: KdfParams = DEFAULT_KDF,
  ): Promise<void> {
    const { file, dataKey } = await createVaultFile(engine, JSON.stringify(data), passphrases, kdf);
    dataKey.fill(0);
    await storage.write(fileName, JSON.stringify(file, null, 2));
  }
}
