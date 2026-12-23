import { parseVaultFile, type VaultFile } from './crypto.js';
import { DriveClient, DriveError, type DriveClientOptions, type DriveFile, type TokenSource } from './drive.js';
import type { ProfileRegistry } from './profiles.js';
import type { Storage } from './storage.js';
import type { DriveVaults, MergePreview, ProfileSyncStatus, SyncChoice, SyncStatus } from '../shared/sync.js';
import { applyChoices, mergeVaults, type MergePlan, type MergeSide } from '../shared/merge.js';
import type { VaultData } from '../shared/types.js';
import type { ProfileInfo } from '../shared/profiles.js';

/**
 * Keeps a profile's encrypted vault file in step with a copy in the owner's Google Drive, so the
 * PC and the phone open the same vault.
 *
 * Only the encrypted file ever leaves the device: Google sees the same unreadable file that sits in
 * the data folder. Sync works on whole files. For each synced profile HeirFolder remembers the Drive
 * revision and the file's fingerprint (SHA-256) as they were at the last sync, and compares:
 *
 *   changed here | changed in Drive | what happens
 *   no           | no               | nothing
 *   yes          | no               | this copy is uploaded
 *   no           | yes              | the Drive copy is downloaded and replaces this one
 *   yes          | yes              | a conflict: nothing is overwritten until the owner chooses
 *
 * A conflict is settled by keeping this device's copy, keeping the Drive copy, or keeping both (the
 * Drive copy becomes a separate profile). Merging the two record by record comes later.
 *
 * What HeirFolder remembers is kept in sync.json next to the vaults. It holds Drive file ids and
 * fingerprints, nothing secret.
 */

export const SYNC_FILE = 'sync.json';

/** The Google account HeirFolder syncs with. The desktop signs in through the browser; a phone natively. */
export interface DriveAccount {
  /** True once someone has signed in (a refresh token is saved). */
  connected(): Promise<boolean>;
  /** An access token for Drive. Throws DriveError(401) if the account isn't connected any more. */
  token: TokenSource;
  /** Desktop: the address of Google's sign-in page, to send the browser to. `returnTo` is HeirFolder's own address. */
  connectUrl?(returnTo: string): Promise<string>;
  /** Phone: sign in right here (Android shows its own account picker). Throws SyncError if it didn't work. */
  connect?(): Promise<void>;
  /**
   * Desktop: the address of Google's file picker (which also signs in), to choose a file someone
   * shared. The browser comes back to `returnTo` with the file picked.
   */
  pickUrl?(returnTo: string): Promise<string>;
  /** Phone: show Google's file picker (signing in if needed) and give the ids of the files picked. */
  pick?(): Promise<string[]>;
  /** Sign out: forget (and revoke) the saved token. */
  disconnect(): Promise<void>;
  /** Why the last sign-in didn't work, if it didn't. */
  lastError?(): string | null;
}

interface SyncEntry {
  fileId: string;
  /** The Drive revision at the last sync. null: never synced (linked to a file already in Drive). */
  baseRevision: string | null;
  /** SHA-256 of this device's file at the last sync. */
  baseHash: string | null;
  lastSyncedAt: string | null;
  /** Set while both copies have changed, until the owner chooses. */
  conflict: { driveModifiedTime: string } | null;
  /** The last problem, shown in Settings. Cleared by the next sync that works. */
  error: string | null;
}

interface SyncFile {
  version: 1;
  account: string | null;
  profiles: Record<string, SyncEntry>;
}

export interface SyncEngineOptions {
  storage: Storage;
  profiles: ProfileRegistry;
  account: DriveAccount;
  drive?: DriveClientOptions;
  /** Wait this long after a save before uploading, so a burst of edits is uploaded once. */
  pushDelayMs?: number;
  /** The longest sign-in waits for the latest copy from Drive. */
  pullTimeoutMs?: number;
  now?: () => Date;
}

export class SyncError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The same owner passphrase slot (same salt) means the same vault, so one copy may replace the other.
 * Family passphrases can be added or removed on another device, and removing one gives the vault a
 * new data key, but the owner's slot keeps its salt.
 */
function sameVault(a: VaultFile, b: VaultFile): boolean {
  const owner = (f: VaultFile) => f.keySlots.find((s) => s.role === 'owner')?.salt;
  return owner(a) !== undefined && owner(a) === owner(b);
}

function describe(err: unknown): string {
  if (err instanceof DriveError) {
    if (err.status === 0) return "Couldn't reach Google Drive. HeirFolder will try again.";
    if (err.status === 401) return 'Google sign-in has expired. Connect Google Drive again.';
    if (err.status === 403) return `Google Drive refused: ${err.message}`;
    if (err.temporary) return 'Google Drive is having problems. HeirFolder will try again.';
    return `Google Drive answered: ${err.message}`;
  }
  if (err instanceof SyncError) return err.message;
  return 'Sync failed unexpectedly.';
}

export class SyncEngine {
  private readonly drive: DriveClient;
  private readonly storage: Storage;
  private readonly profiles: ProfileRegistry;
  private readonly account: DriveAccount;
  private readonly pushDelayMs: number;
  private readonly pullTimeoutMs: number;
  private readonly now: () => Date;
  /** Sync jobs run one at a time, so two can't upload or replace the same file at once. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private folderId: string | null = null;

  constructor(options: SyncEngineOptions) {
    this.storage = options.storage;
    this.profiles = options.profiles;
    this.account = options.account;
    this.drive = new DriveClient(options.account.token, options.drive);
    this.pushDelayMs = options.pushDelayMs ?? 3_000;
    this.pullTimeoutMs = options.pullTimeoutMs ?? 5_000;
    this.now = options.now ?? (() => new Date());
    // Upload after every save, once things go quiet.
    this.profiles.onSaved = (id) => this.schedule(id);
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<SyncFile> {
    const text = await this.storage.read(SYNC_FILE);
    if (text === null) return { version: 1, account: null, profiles: {} };
    const parsed = JSON.parse(text) as SyncFile;
    return { version: 1, account: parsed.account ?? null, profiles: parsed.profiles ?? {} };
  }

  private async save(state: SyncFile): Promise<void> {
    await this.storage.write(SYNC_FILE, JSON.stringify(state, null, 2));
  }

  private async entry(profileId: string): Promise<SyncEntry | undefined> {
    return (await this.load()).profiles[profileId];
  }

  private async put(profileId: string, entry: SyncEntry | null): Promise<void> {
    const state = await this.load();
    if (entry) state.profiles[profileId] = entry;
    else delete state.profiles[profileId];
    await this.save(state);
  }

  async status(profileId: string): Promise<SyncStatus> {
    const state = await this.load();
    const connected = await this.account.connected();
    return {
      connected,
      account: connected ? state.account : null,
      connectError: this.account.lastError?.() ?? null,
      canConnect: !!(this.account.connectUrl || this.account.connect),
      profile: this.profileStatus(state.profiles[profileId], connected),
    };
  }

  private profileStatus(entry: SyncEntry | undefined, connected: boolean): ProfileSyncStatus {
    if (!entry) return { state: 'off', lastSyncedAt: null, message: 'This profile is kept on this device only.' };
    const base = { lastSyncedAt: entry.lastSyncedAt };
    if (!connected) return { ...base, state: 'error', message: 'Connect Google Drive to keep syncing this profile.' };
    if (entry.conflict) {
      return {
        ...base,
        state: 'conflict',
        message: 'This profile was changed here and in Google Drive since the last sync. Choose which copy to keep.',
        driveModifiedTime: entry.conflict.driveModifiedTime,
      };
    }
    if (entry.error) return { ...base, state: 'error', message: entry.error };
    return { ...base, state: 'synced', message: 'Synced with Google Drive.' };
  }

  /**
   * Start connecting Google. On the desktop this gives the address of Google's sign-in page, and
   * the browser comes back when it's done. On a phone, sign-in happens right away.
   */
  async connect(returnTo: string | undefined): Promise<{ url?: string }> {
    if (this.account.connectUrl) {
      if (!returnTo) throw new SyncError(400, 'Connect from the HeirFolder window');
      return { url: await this.account.connectUrl(returnTo) };
    }
    if (!this.account.connect) throw new SyncError(404, 'Google sign-in is not available here');
    await this.account.connect();
    await this.connected();
    return {};
  }

  /** Called once sign-in has worked: remember which Google account it is. */
  async connected(): Promise<void> {
    const email = await this.drive.accountEmail().catch(() => null);
    await this.exclusive(async () => {
      const state = await this.load();
      state.account = email;
      // Problems from before (an expired sign-in, say) may be gone now.
      for (const entry of Object.values(state.profiles)) entry.error = null;
      await this.save(state);
    });
  }

  /**
   * True where Google is signed in to right here (a phone): the launch screen can then connect Google
   * and add a profile from Drive before anyone has signed in to HeirFolder. Nobody but the phone's
   * owner is at a phone's launch screen; the desktop app never allows it.
   */
  get signsInHere(): boolean {
    return !!this.account.connect && !this.account.connectUrl;
  }

  /** The vaults in the HeirFolder folder in Drive that aren't on this device yet. */
  async driveVaults(): Promise<DriveVaults> {
    if (!(await this.account.connected())) return { connected: false, vaults: [] };
    let files: DriveFile[];
    try {
      files = await this.drive.list(await this.folder());
    } catch (err) {
      throw new SyncError(502, describe(err));
    }
    const linked = new Set(Object.values((await this.load()).profiles).map((e) => e.fileId));
    return {
      connected: true,
      vaults: files
        .filter((f) => !linked.has(f.id))
        .map((f) => ({ fileId: f.id, name: f.appProperties?.kinfolioProfile ?? f.name.replace(/\.kinfolio\.json$/, ''), modifiedTime: f.modifiedTime })),
    };
  }

  /**
   * Add a profile from a vault in Drive, and keep it synced. The passphrase (either one) must open
   * it, as when opening a vault file. Throws ProfileValidationError for a wrong name or passphrase.
   */
  openFromDrive(fileId: string, input: { name: unknown; passphrase: unknown }): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      await this.requireConnected();
      let remote: DriveFile | null;
      let text: string;
      try {
        remote = await this.drive.get(fileId);
        if (!remote) throw new SyncError(404, 'That vault is no longer in Google Drive');
        text = await this.drive.download(fileId);
      } catch (err) {
        if (err instanceof SyncError) throw err;
        throw new SyncError(502, describe(err));
      }
      const profile = await this.profiles.importVault({ name: input.name, passphrase: input.passphrase, vault: text });
      const file = await this.profiles.file(profile.id);
      const stored = file && (await this.storage.read(file.file));
      if (!stored) throw new SyncError(500, 'The vault was not saved');
      await this.put(profile.id, {
        fileId: remote.id,
        baseRevision: remote.headRevisionId,
        baseHash: await sha256(stored),
        lastSyncedAt: this.now().toISOString(),
        conflict: null,
        error: null,
      });
      return profile;
    });
  }

  /** Sign out of Google. Every profile stays on this device; their Drive copies stay in Drive. */
  disconnect(): Promise<void> {
    return this.exclusive(async () => {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
      await this.account.disconnect();
      this.folderId = null;
      await this.save({ version: 1, account: null, profiles: {} });
    });
  }

  private async folder(): Promise<string> {
    this.folderId ??= await this.drive.folder();
    return this.folderId;
  }

  private async requireConnected(): Promise<void> {
    if (!(await this.account.connected())) throw new SyncError(409, 'Connect Google Drive first');
  }

  /** The profile's file in Drive, for sharing. Throws SyncError if the profile isn't synced. */
  private async sharedFile(profileId: string): Promise<string> {
    await this.requireConnected();
    const entry = await this.entry(profileId);
    if (!entry) throw new SyncError(409, 'Turn on Google Drive sync for this profile first. What you share is its copy in Google Drive.');
    return entry.fileId;
  }

  /**
   * Share the profile's vault file in Drive with someone's Google account, read-only. Google emails
   * them a link with `message`. Returns Drive's id for that person's access (to stop sharing later).
   */
  async share(profileId: string, email: string, message: string): Promise<{ permissionId: string }> {
    const fileId = await this.sharedFile(profileId);
    try {
      return { permissionId: (await this.drive.share(fileId, email, message)).id };
    } catch (err) {
      if (err instanceof DriveError && err.status === 400) {
        throw new SyncError(422, `Google Drive couldn't share with ${email}. Check the address: it needs to be the person's Google account.`);
      }
      throw new SyncError(err instanceof SyncError ? err.status : 502, describe(err));
    }
  }

  /** Stop sharing the profile's vault file with someone. Already stopped counts as done. */
  async unshare(profileId: string, permissionId: string): Promise<void> {
    const fileId = await this.sharedFile(profileId);
    try {
      await this.drive.unshare(fileId, permissionId);
    } catch (err) {
      throw new SyncError(err instanceof SyncError ? err.status : 502, describe(err));
    }
  }

  /**
   * The Drive access ids the profile's file is shared through right now, or null when that can't be
   * checked (not synced, not connected, or Drive out of reach).
   */
  async sharedWith(profileId: string): Promise<string[] | null> {
    try {
      const fileId = await this.sharedFile(profileId);
      return (await this.drive.permissions(fileId)).filter((p) => p.role !== 'owner').map((p) => p.id);
    } catch {
      return null;
    }
  }

  /** Start syncing a profile: upload it, or link it to the copy already in Drive. */
  enable(profileId: string): Promise<ProfileSyncStatus> {
    return this.exclusive(async () => {
      await this.requireConnected();
      if (await this.entry(profileId)) return this.syncLocked(profileId);
      const profile = await this.profiles.file(profileId);
      if (!profile) throw new SyncError(404, 'That profile does not exist');
      const text = await this.storage.read(profile.file);
      if (text === null) throw new SyncError(404, 'That profile has no vault file');
      const folder = await this.folder();
      const existing = (await this.drive.list(folder)).find((f) => f.name === profile.file);
      if (existing) {
        // A copy from earlier (or from another device): compare before anything is overwritten.
        await this.put(profileId, { fileId: existing.id, baseRevision: null, baseHash: null, lastSyncedAt: null, conflict: null, error: null });
        return this.syncLocked(profileId);
      }
      const created = await this.drive.create(folder, profile.file, text, { kinfolioProfile: profile.name });
      await this.put(profileId, {
        fileId: created.id,
        baseRevision: created.headRevisionId,
        baseHash: await sha256(text),
        lastSyncedAt: this.now().toISOString(),
        conflict: null,
        error: null,
      });
      return this.profileStatus(await this.entry(profileId), true);
    });
  }

  /** Stop syncing a profile. Its copy in Drive is left where it is. */
  disable(profileId: string): Promise<void> {
    return this.exclusive(async () => {
      clearTimeout(this.timers.get(profileId));
      this.timers.delete(profileId);
      await this.put(profileId, null);
    });
  }

  /** Sync one profile now. Problems are recorded in its status, not thrown. */
  sync(profileId: string): Promise<ProfileSyncStatus> {
    return this.exclusive(() => this.syncLocked(profileId));
  }

  /** Before someone signs in: fetch the latest copy from Drive, but never wait too long or fail sign-in. */
  async beforeSignIn(profileId: string): Promise<void> {
    if (!(await this.entry(profileId))) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.sync(profileId).catch(() => undefined),
      new Promise((resolve) => (timer = setTimeout(resolve, this.pullTimeoutMs))),
    ]);
    clearTimeout(timer);
  }

  /** Upload a profile a little while after it was saved. */
  private schedule(profileId: string): void {
    clearTimeout(this.timers.get(profileId));
    const timer = setTimeout(() => {
      this.timers.delete(profileId);
      void this.sync(profileId).catch(() => undefined);
    }, this.pushDelayMs);
    // Don't keep a Node process alive just for this.
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(profileId, timer);
  }

  /** Upload now what's waiting for things to go quiet, and wait for any sync under way (for tests and shutting down). */
  async flush(): Promise<void> {
    const ids = [...this.timers.keys()];
    for (const id of ids) clearTimeout(this.timers.get(id));
    this.timers.clear();
    for (const id of ids) await this.sync(id);
    await this.queue;
  }

  private async syncLocked(profileId: string): Promise<ProfileSyncStatus> {
    const entry = await this.entry(profileId);
    if (!entry) return this.profileStatus(undefined, await this.account.connected());
    if (!(await this.account.connected())) return this.profileStatus(entry, false);
    if (!(await this.profiles.file(profileId))) {
      // The profile was deleted here. Stop syncing it; the Drive copy stays.
      await this.put(profileId, null);
      return this.profileStatus(undefined, true);
    }
    try {
      await this.compare(profileId, entry);
      entry.error = null;
    } catch (err) {
      entry.error = describe(err);
    }
    // compare() may have replaced the entry (a new Drive file id); keep its changes.
    const latest = (await this.entry(profileId)) ?? entry;
    latest.error = entry.error;
    await this.put(profileId, latest);
    return this.profileStatus(latest, true);
  }

  private async compare(profileId: string, entry: SyncEntry): Promise<void> {
    const profile = await this.profiles.file(profileId);
    if (!profile) throw new SyncError(404, 'That profile does not exist');
    const local = await this.storage.read(profile.file);
    if (local === null) throw new SyncError(404, 'That profile has no vault file');
    const localHash = await sha256(local);
    const remote = await this.drive.get(entry.fileId);

    if (!remote) {
      // The Drive copy was deleted (or put in the bin). This device's copy is the only one: upload it again.
      const created = await this.drive.create(await this.folder(), profile.file, local, { kinfolioProfile: profile.name });
      await this.markSynced(profileId, entry, created, localHash);
      return;
    }

    const localChanged = localHash !== entry.baseHash;
    const remoteChanged = remote.headRevisionId !== entry.baseRevision;
    if (!localChanged && !remoteChanged) {
      if (entry.conflict) await this.markSynced(profileId, entry, remote, localHash);
      return;
    }
    if (localChanged && !remoteChanged) {
      const updated = await this.drive.update(entry.fileId, local);
      await this.markSynced(profileId, entry, updated, localHash);
      return;
    }

    const text = await this.drive.download(entry.fileId);
    const remoteHash = await sha256(text);
    if (remoteHash === localHash) {
      // Both sides hold the same file (say, it was copied by hand): nothing to do.
      await this.markSynced(profileId, entry, remote, localHash);
      return;
    }
    const remoteVault = parseVaultFile(text);
    if (typeof remoteVault === 'string') throw new SyncError(422, "The copy in Google Drive isn't an HeirFolder vault. Nothing was changed here.");
    const localVault = JSON.parse(local) as VaultFile;

    if (localChanged || !sameVault(localVault, remoteVault)) {
      entry.conflict = { driveModifiedTime: remote.modifiedTime };
      await this.put(profileId, entry);
      return;
    }

    // Only Drive changed: take its copy, unless this device saved in the meantime.
    const store = await this.profiles.store(profileId);
    if (!store) throw new SyncError(404, 'That profile does not exist');
    const unchangedHere = async (current: string | null) => current !== null && (await sha256(current)) === localHash;
    let result = await store.replaceFile(text, unchangedHere);
    if (result === 'other-vault') {
      // The owner removed a family passphrase on another device, which re-locked the vault with a
      // new key. Sign everyone out here so they sign in again with the new copy.
      store.close();
      result = await store.replaceFile(text, unchangedHere);
    }
    if (result === 'replaced') await this.markSynced(profileId, entry, remote, remoteHash);
    // 'changed': saved here while downloading. The next sync sees both changed.
  }

  private async markSynced(profileId: string, entry: SyncEntry, file: DriveFile, hash: string): Promise<void> {
    Object.assign(entry, {
      fileId: file.id,
      baseRevision: file.headRevisionId,
      baseHash: hash,
      lastSyncedAt: this.now().toISOString(),
      conflict: null,
      error: null,
    } satisfies Partial<SyncEntry>);
    await this.put(profileId, entry);
  }

  /**
   * Work out a record-by-record merge of this device's copy and the Drive copy. Needs the owner
   * signed in (the copies are decrypted in memory to compare them). Nothing is saved.
   */
  private async prepareMerge(profileId: string, entry: SyncEntry): Promise<{ plan: MergePlan; device: VaultData; drive: VaultData }> {
    const store = await this.profiles.store(profileId);
    if (!store) throw new SyncError(404, 'That profile does not exist');
    let device: VaultData;
    try {
      device = store.read();
    } catch {
      throw new SyncError(409, 'Sign in as the owner to merge');
    }
    const text = await this.drive.download(entry.fileId);
    const drive = await store.openCopy(text);
    if (!drive) throw new SyncError(409, "The Google Drive copy is a different vault, so it can't be merged. Keep one copy, or keep both.");
    // The copy both sides last had, from Drive's revision history, if Drive still keeps it.
    const baseText = entry.baseRevision ? await this.drive.downloadRevision(entry.fileId, entry.baseRevision) : null;
    const base = baseText ? await store.openCopy(baseText) : null;
    return { plan: mergeVaults(base, device, drive), device, drive };
  }

  /** What merging would do. Throws SyncError if there's no conflict, or the copies can't be merged. */
  mergePreview(profileId: string): Promise<MergePreview> {
    return this.exclusive(async () => {
      await this.requireConnected();
      const entry = await this.entry(profileId);
      if (!entry?.conflict) throw new SyncError(409, 'There is no conflict to settle');
      try {
        const { plan } = await this.prepareMerge(profileId, entry);
        return { conflicts: plan.conflicts, fromDevice: plan.fromDevice, fromDrive: plan.fromDrive, threeWay: plan.threeWay };
      } catch (err) {
        if (err instanceof SyncError) throw err;
        throw new SyncError(502, describe(err));
      }
    });
  }

  /**
   * Settle a conflict:
   *  - "device": upload this device's copy over the Drive copy (Drive keeps the old one as a revision).
   *  - "drive":  replace this device's copy with the Drive copy. Anyone signed in is signed out if the
   *              Drive copy is a different vault.
   *  - "both":   the Drive copy becomes a new profile on this device, then this device's copy is uploaded.
   *  - "merge":  both copies' changes, record by record; `picks` chooses a version of each record
   *              changed on both sides (every one needs a pick). The result is saved here and uploaded.
   * Returns the new profile when keeping both.
   */
  resolve(
    profileId: string,
    choice: SyncChoice,
    picks: Record<string, MergeSide> = {},
  ): Promise<{ status: ProfileSyncStatus; added?: { id: string; name: string }; linksRemoved?: number }> {
    return this.exclusive(async () => {
      await this.requireConnected();
      const entry = await this.entry(profileId);
      if (!entry?.conflict) throw new SyncError(409, 'There is no conflict to settle');
      const profile = await this.profiles.file(profileId);
      const store = await this.profiles.store(profileId);
      if (!profile || !store) throw new SyncError(404, 'That profile does not exist');
      let added: { id: string; name: string } | undefined;
      let linksRemoved: number | undefined;
      try {
        if (choice === 'merge') {
          const { plan, device, drive } = await this.prepareMerge(profileId, entry);
          let merged: { data: VaultData; linksRemoved: number };
          try {
            merged = applyChoices(plan, device, drive, picks);
          } catch (err) {
            throw new SyncError(422, (err as Error).message);
          }
          linksRemoved = merged.linksRemoved;
          await store.update((d) => void Object.assign(d, merged.data));
          const local = await this.storage.read(profile.file);
          if (local === null) throw new SyncError(404, 'That profile has no vault file');
          const updated = await this.drive.update(entry.fileId, local);
          await this.markSynced(profileId, entry, updated, await sha256(local));
        } else if (choice === 'drive') {
          const text = await this.drive.download(entry.fileId);
          if (typeof parseVaultFile(text) === 'string') throw new SyncError(422, "The copy in Google Drive isn't an HeirFolder vault");
          const remote = await this.drive.get(entry.fileId);
          if (!remote) throw new SyncError(409, 'The copy in Google Drive is gone');
          if ((await store.replaceFile(text)) === 'other-vault') {
            // A different vault: sign everyone out so it opens with its own passphrases.
            store.close();
            await store.replaceFile(text);
          }
          await this.markSynced(profileId, entry, remote, await sha256(text));
        } else {
          if (choice === 'both') {
            const text = await this.drive.download(entry.fileId);
            if (typeof parseVaultFile(text) === 'string') throw new SyncError(422, "The copy in Google Drive isn't an HeirFolder vault");
            added = await this.profiles.adopt(`${profile.name} (Drive copy)`, text);
          }
          const local = await this.storage.read(profile.file);
          if (local === null) throw new SyncError(404, 'That profile has no vault file');
          const updated = await this.drive.update(entry.fileId, local);
          await this.markSynced(profileId, entry, updated, await sha256(local));
        }
      } catch (err) {
        // A merge that needs more picks, or can't be done, isn't a sync problem: the conflict stands.
        if (err instanceof SyncError && (err.status === 422 || err.status === 409)) throw err;
        entry.error = describe(err);
        await this.put(profileId, entry);
        throw new SyncError(err instanceof SyncError ? err.status : 502, describe(err));
      }
      return { status: this.profileStatus(entry, true), added, linksRemoved };
    });
  }
}
