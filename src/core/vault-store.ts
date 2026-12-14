import { toBase64Url } from './bytes.js';
import {
  createVaultFile,
  DEFAULT_KDF,
  openSlot,
  readPayload,
  writePayload,
  type CryptoEngine,
  type KdfParams,
  type VaultFile,
} from './crypto.js';
import type { Storage } from './storage.js';
import type { Role, VaultData } from '../shared/types.js';

interface Session {
  role: Role;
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
    const { role, dataKey } = await openSlot(this.engine, file, passphrase);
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
    this.sessions.set(token, { role, lastSeen: Date.now() });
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
