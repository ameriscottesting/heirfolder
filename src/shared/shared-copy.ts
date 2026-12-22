/**
 * A vault someone shared with you in Google Drive (the family side of "Share with family"), as the
 * app's screens see it. HeirFolder keeps a copy on this device and in your own Drive, and refreshes
 * both from the shared file whenever you open it.
 */
export interface SharedCopyStatus {
  /** The profile name the vault had where it was shared from, e.g. "Eric Ouellette". */
  from: string;
  /** When this copy last matched the shared file (ISO time). */
  lastRefreshedAt: string;
  /** The shared file can't be reached any more (unshared, deleted, or the account closed). */
  lost: boolean;
  /** One sentence for the family member. */
  message: string;
  /** True while this copy also lives in the family member's own Google Drive. */
  inOwnDrive: boolean;
}

/** What picking in Google's file picker gave. */
export interface PickResult {
  /** Desktop: open this address (Google's picker); the browser comes back with the pick. */
  url?: string;
  /** Phone: the files picked. */
  fileIds?: string[];
}

/** How long before HeirFolder reminds a family member to open their copy again. */
export const REFRESH_REMINDER_DAYS = 90;
