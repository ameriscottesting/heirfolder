/** Google Drive sync, as the app's screens see it. */

export type SyncState = 'off' | 'synced' | 'conflict' | 'error';

/** How one profile's sync stands. */
export interface ProfileSyncStatus {
  state: SyncState;
  /** When this profile last matched its Drive copy (ISO time), if ever. */
  lastSyncedAt: string | null;
  /** One sentence for the owner. */
  message: string;
  /** When there's a conflict: when the Drive copy was last changed. */
  driveModifiedTime?: string;
}

export interface SyncStatus {
  /** A Google account is signed in. */
  connected: boolean;
  /** Its email address, when known. */
  account: string | null;
  /** Why the last attempt to connect didn't work. */
  connectError: string | null;
  /** This app connects through Google's web page (the desktop app). */
  canConnect: boolean;
  /** The profile that's open. */
  profile: ProfileSyncStatus;
}

/**
 * Settling a conflict: keep this device's copy, the Drive copy, or both (Drive's becomes a new
 * profile), or merge them record by record.
 */
export type SyncChoice = 'device' | 'drive' | 'both' | 'merge';
export const SYNC_CHOICES: readonly SyncChoice[] = ['device', 'drive', 'both', 'merge'];

/** What merging would do, before anything is saved. */
export interface MergePreview {
  /** Records changed on both sides: the owner picks a version of each. */
  conflicts: import('./merge.js').MergeConflict[];
  /** Records that would come from each side. */
  fromDevice: number;
  fromDrive: number;
  /** False when Drive no longer had the last synced version, so deletions can't be told apart from additions. */
  threeWay: boolean;
}

/** A vault in the HeirFolder folder in Google Drive, offered on the phone's launch screen. */
export interface DriveVault {
  fileId: string;
  /** The profile's name on the device that uploaded it. */
  name: string;
  modifiedTime: string;
}

export interface DriveVaults {
  connected: boolean;
  vaults: DriveVault[];
}
