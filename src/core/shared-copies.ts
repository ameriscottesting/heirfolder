import { parseVaultFile } from './crypto.js';
import { DriveClient, DriveError, type DriveClientOptions, type DriveFile } from './drive.js';
import type { ProfileRegistry } from './profiles.js';
import type { Storage } from './storage.js';
import { sha256, SyncError, type DriveAccount } from './sync.js';
import type { ProfileInfo } from '../shared/profiles.js';
import type { PickResult, SharedCopyStatus } from '../shared/shared-copy.js';

/**
 * The family side of "Share with family".
 *
 * The owner's HeirFolder shares their vault file in Drive with a family member's Google account
 * (sync.ts). HeirFolder only has the `drive.file` permission, so the family member's HeirFolder can't
 * see that file until they pick it once in Google's file picker. After that it can read it for good.
 *
 * Opening it adds a profile on this device, and saves a copy of the file in the family member's
 * own Drive, in their own HeirFolder folder. That copy is what survives if the owner's Google account
 * is ever closed. Every time the profile is opened, HeirFolder checks the shared file: if the owner
 * changed it, both copies are brought up to date. The copy is never written back to the owner.
 *
 * What HeirFolder remembers is kept in shared.json next to the vaults: Drive file ids and times,
 * nothing secret.
 */

export const SHARED_FILE = 'shared.json';

interface SharedEntry {
  /** The owner's file, shared with this account. */
  sourceFileId: string;
  /** Its Drive revision when this copy was last refreshed. */
  sourceRevision: string;
  /** The profile name it had where it came from. */
  from: string;
  /** The copy in this account's own Drive, if it could be made. */
  copyFileId: string | null;
  lastRefreshedAt: string;
  lost: boolean;
  /** The last problem refreshing, if any. */
  error: string | null;
}

interface SharedFile {
  version: 1;
  profiles: Record<string, SharedEntry>;
}

export interface SharedCopiesOptions {
  storage: Storage;
  profiles: ProfileRegistry;
  account: DriveAccount;
  drive?: DriveClientOptions;
  /** The longest opening a profile waits for the latest copy. */
  refreshTimeoutMs?: number;
  now?: () => Date;
}

/** The owner's slot (its salt) says which vault a file is: a different one is never taken in. */
function ownerSalt(text: string): string | null {
  const vault = parseVaultFile(text);
  return typeof vault === 'string' ? null : vault.keySlots.find((s) => s.role === 'owner')?.salt ?? null;
}

export class SharedCopies {
  private readonly drive: DriveClient;
  private readonly storage: Storage;
  private readonly profiles: ProfileRegistry;
  private readonly account: DriveAccount;
  private readonly refreshTimeoutMs: number;
  private readonly now: () => Date;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: SharedCopiesOptions) {
    this.storage = options.storage;
    this.profiles = options.profiles;
    this.account = options.account;
    this.drive = new DriveClient(options.account.token, options.drive);
    this.refreshTimeoutMs = options.refreshTimeoutMs ?? 5_000;
    this.now = options.now ?? (() => new Date());
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<SharedFile> {
    const text = await this.storage.read(SHARED_FILE);
    if (text === null) return { version: 1, profiles: {} };
    return { version: 1, profiles: (JSON.parse(text) as SharedFile).profiles ?? {} };
  }

  private async put(profileId: string, entry: SharedEntry | null): Promise<void> {
    const state = await this.load();
    if (entry) state.profiles[profileId] = entry;
    else delete state.profiles[profileId];
    await this.storage.write(SHARED_FILE, JSON.stringify(state, null, 2));
  }

  /** True where this device can show Google's file picker. */
  get canPick(): boolean {
    return !!(this.account.pickUrl || this.account.pick);
  }

  /**
   * Google's file picker, to choose the vault someone shared. On the desktop this gives the picker's
   * address (the browser comes back to `returnTo` with the pick). On a phone it shows the picker and
   * gives the files picked.
   */
  async pick(returnTo: string | undefined): Promise<PickResult> {
    if (this.account.pickUrl) {
      if (!returnTo) throw new SyncError(400, 'Open HeirFolder’s window to pick a file');
      return { url: await this.account.pickUrl(returnTo) };
    }
    if (!this.account.pick) throw new SyncError(404, 'Google’s file picker is not available here');
    const fileIds = await this.account.pick();
    if (!fileIds.length) throw new SyncError(409, 'No file was picked');
    return { fileIds };
  }

  /**
   * Add a profile from a vault shared with this Google account. The passphrase must open it (any of
   * its passphrases). A copy goes into this account's own HeirFolder folder in Drive.
   */
  open(fileId: string, input: { name: unknown; passphrase: unknown }): Promise<ProfileInfo> {
    return this.exclusive(async () => {
      if (!(await this.account.connected())) throw new SyncError(409, 'Connect Google Drive first');
      let source: DriveFile | null;
      let text: string;
      try {
        source = await this.drive.get(fileId);
        if (!source) throw new SyncError(404, 'HeirFolder can’t see that file. Pick it again in Google’s file picker.');
        text = await this.drive.download(fileId);
      } catch (err) {
        if (err instanceof SyncError) throw err;
        if (err instanceof DriveError && (err.status === 404 || err.status === 403)) {
          throw new SyncError(404, 'HeirFolder can’t see that file. Pick it again in Google’s file picker.');
        }
        throw new SyncError(502, err instanceof DriveError && err.status === 0 ? 'Couldn’t reach Google Drive.' : `Google Drive answered: ${(err as Error).message}`);
      }
      if (typeof parseVaultFile(text) === 'string') throw new SyncError(422, 'That file isn’t an HeirFolder vault. Pick the vault that was shared with you.');
      const profile = await this.profiles.importVault({ name: input.name, passphrase: input.passphrase, vault: text });
      const entry: SharedEntry = {
        sourceFileId: source.id,
        sourceRevision: source.headRevisionId,
        from: source.appProperties?.kinfolioProfile ?? source.name.replace(/\.kinfolio\.json$/, ''),
        copyFileId: null,
        lastRefreshedAt: this.now().toISOString(),
        lost: false,
        error: null,
      };
      try {
        entry.copyFileId = (await this.saveOwnCopy(profile.id, profile.name, null, text)).id;
      } catch (err) {
        entry.error = `Couldn’t save a copy in your Google Drive yet: ${(err as Error).message}`;
      }
      await this.put(profile.id, entry);
      return profile;
    });
  }

  /** Create or update the copy in this account's own Drive. */
  private async saveOwnCopy(profileId: string, name: string, copyFileId: string | null, text: string): Promise<DriveFile> {
    if (copyFileId && (await this.drive.get(copyFileId))) return this.drive.update(copyFileId, text);
    return this.drive.create(await this.drive.folder(), `${profileId}.shared-copy.kinfolio.json`, text, { kinfolioProfile: name, kinfolioSharedCopy: 'true' });
  }

  /** How this profile's shared copy stands, or null if it isn't one. */
  async status(profileId: string): Promise<SharedCopyStatus | null> {
    const entry = (await this.load()).profiles[profileId];
    return entry ? this.describe(entry) : null;
  }

  private describe(entry: SharedEntry): SharedCopyStatus {
    const message = entry.lost
      ? `The vault ${entry.from} shared with you can’t be reached any more. This copy is kept, as it was when it was last refreshed.`
      : entry.error ?? `A copy of ${entry.from}’s vault, refreshed each time you open it.`;
    return { from: entry.from, lastRefreshedAt: entry.lastRefreshedAt, lost: entry.lost, message, inOwnDrive: entry.copyFileId !== null };
  }

  /**
   * Bring this copy up to date with the shared file, and the copy in this account's own Drive with
   * it. Returns the status, or null if the profile isn't a shared copy.
   */
  refresh(profileId: string): Promise<SharedCopyStatus | null> {
    return this.exclusive(async () => {
      const entry = (await this.load()).profiles[profileId];
      if (!entry) return null;
      const profile = await this.profiles.file(profileId);
      const store = await this.profiles.store(profileId);
      if (!profile || !store) return null;
      try {
        if (!(await this.account.connected())) throw new SyncError(409, 'Connect Google Drive to refresh this copy.');
        let source: DriveFile | null;
        try {
          source = await this.drive.get(entry.sourceFileId);
        } catch (err) {
          if (err instanceof DriveError && (err.status === 403 || err.status === 404)) source = null;
          else throw err;
        }
        if (!source) {
          entry.lost = true;
          entry.error = null;
        } else {
          entry.lost = false;
          if (source.headRevisionId !== entry.sourceRevision) {
            const text = await this.drive.download(source.id);
            const local = await this.storage.read(profile.file);
            if (ownerSalt(text) === null || ownerSalt(text) !== (local && ownerSalt(local))) {
              throw new SyncError(409, `The shared file is now a different vault, so this copy was kept as it is. Ask ${entry.from} to share it again.`);
            }
            if (local === null || (await sha256(local)) !== (await sha256(text))) {
              if ((await store.replaceFile(text)) === 'other-vault') {
                // Re-locked by the owner (they removed a family passphrase): everyone signs in again.
                store.close();
                await store.replaceFile(text);
              }
            }
            entry.sourceRevision = source.headRevisionId;
          }
          entry.lastRefreshedAt = this.now().toISOString();
          entry.error = null;
        }
        // Keep the copy in this account's own Drive current too (and make it, if it's missing).
        const local = await this.storage.read(profile.file);
        if (local !== null) {
          try {
            const copy = entry.copyFileId ? await this.drive.get(entry.copyFileId) : null;
            if (!copy) entry.copyFileId = (await this.saveOwnCopy(profileId, profile.name, null, local)).id;
            else if ((await sha256(await this.drive.download(copy.id))) !== (await sha256(local))) await this.drive.update(copy.id, local);
          } catch (err) {
            if (!entry.lost) entry.error = `Couldn’t update the copy in your Google Drive: ${(err as Error).message}`;
          }
        }
      } catch (err) {
        entry.error = err instanceof SyncError
          ? err.message
          : err instanceof DriveError && err.temporary
            ? 'Couldn’t reach Google Drive, so this copy wasn’t refreshed. HeirFolder will try again next time.'
            : `Couldn’t refresh: ${(err as Error).message}`;
      }
      await this.put(profileId, entry);
      return this.describe(entry);
    });
  }

  /** Before someone signs in to a shared copy: refresh it, but don't hold them up for long. */
  async beforeSignIn(profileId: string): Promise<void> {
    if (!(await this.load()).profiles[profileId]) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.refresh(profileId).catch(() => undefined),
      new Promise((resolve) => (timer = setTimeout(resolve, this.refreshTimeoutMs))),
    ]);
    clearTimeout(timer);
  }

  /** The profile was deleted: forget it. */
  async forget(profileId: string): Promise<void> {
    await this.exclusive(() => this.put(profileId, null));
  }
}
