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

/** Settling a conflict: keep this device's copy, the Drive copy, or both (Drive's becomes a new profile). */
export type SyncChoice = 'device' | 'drive' | 'both';
export const SYNC_CHOICES: readonly SyncChoice[] = ['device', 'drive', 'both'];
