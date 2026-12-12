import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  createVaultFile,
  DEFAULT_KDF,
  openSlot,
  readPayload,
  writePayload,
  type KdfParams,
  type VaultFile,
} from './crypto.js';
import type { Role, VaultData } from '../shared/types.js';

interface Session {
  role: Role;
  lastSeen: number;
}

/**
 * Owns the encrypted vault file and the in-memory decrypted copy.
 * Data is only held in memory while at least one session is signed in.
 */
export class VaultStore {
  private file: VaultFile | null = null;
  private dataKey: Buffer | null = null;
  private data: VaultData | null = null;
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly path: string,
    private readonly idleTimeoutMs = 15 * 60 * 1000,
  ) {}

  exists(): boolean {
    return existsSync(this.path);
  }

  private load(): VaultFile {
    if (!this.file) {
      if (!this.exists()) throw new Error(`No vault found at ${this.path}. Run "npm run vault:demo" first.`);
      this.file = JSON.parse(readFileSync(this.path, 'utf8')) as VaultFile;
    }
    return this.file;
  }

  /** Throws WrongPassphraseError if the passphrase opens no slot. Returns a session token. */
  signIn(passphrase: string): { token: string; role: Role } {
    const file = this.load();
    const { role, dataKey } = openSlot(file, passphrase);
    if (!this.data) {
      this.dataKey = dataKey;
      this.data = JSON.parse(readPayload(file, dataKey)) as VaultData;
    }
    const token = randomBytes(32).toString('base64url');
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
   * passphrase before something that can't be undone. Throws WrongPassphraseError.
   */
  roleFor(passphrase: string): Role {
    const { role, dataKey } = openSlot(this.load(), passphrase);
    dataKey.fill(0);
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

  /** Apply a change and persist it, re-encrypted, with an atomic file replace. */
  update<T>(change: (data: VaultData) => T): T {
    if (!this.data || !this.dataKey) throw new Error('Vault is locked');
    const draft = structuredClone(this.data);
    const result = change(draft);
    const next = writePayload(this.load(), this.dataKey, JSON.stringify(draft));
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
    this.file = next;
    this.data = draft;
    return result;
  }

  static create(
    path: string,
    data: VaultData,
    passphrases: Record<Role, string>,
    kdf: KdfParams = DEFAULT_KDF,
  ): void {
    const { file } = createVaultFile(JSON.stringify(data), passphrases, kdf);
    writeFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 });
  }
}
