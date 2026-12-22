/**
 * Family passphrases, as the owner's Settings sees them. Each family member can have their own
 * passphrase, so one person's access can be removed without changing anyone else's.
 */

export interface FamilyPassphraseInfo {
  id: string;
  /** Who it's for, e.g. "Maria". */
  name: string;
  /** When it was added (ISO time). Null for a passphrase set before HeirFolder kept one per person. */
  addedAt: string | null;
  /**
   * False for a passphrase set before HeirFolder kept one per person, until the owner types it once.
   * HeirFolder needs that before it can remove anyone else and keep this passphrase working.
   */
  confirmed: boolean;
  /** The Google account the vault is shared with in Drive, for this person, if any. */
  sharedWith: { email: string; sharedAt: string } | null;
}

export interface FamilyPassphrases {
  passphrases: FamilyPassphraseInfo[];
  /** The most a vault holds. */
  max: number;
}

export const MAX_FAMILY_NAME_LENGTH = 40;

/** The name shown for a family passphrase set before HeirFolder kept one per person. */
export const UNNAMED_FAMILY_NAME = 'Family passphrase';

/** Checks who a family passphrase is for. `otherNames`: the other family passphrases' names. */
export function validateFamilyName(value: unknown, otherNames: string[]): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) return 'Enter who this passphrase is for';
  if (name.length > MAX_FAMILY_NAME_LENGTH) return `Keep the name to ${MAX_FAMILY_NAME_LENGTH} characters or fewer`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'The name contains characters that are not allowed';
  if (otherNames.some((n) => n.toLowerCase() === name.toLowerCase())) return 'There is already a family passphrase with this name';
  return null;
}

/** Checks a Google account's email address, before Drive is asked to share with it. */
export function validateShareEmail(value: unknown): string | null {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!email) return 'Enter their Google account’s email address';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter an email address like maria@gmail.com';
  return null;
}

/** Where family members get HeirFolder. */
export const KINFOLIO_HOME = 'https://ameriscottesting.github.io/heirfolder/';

/** The note in Google's "shared with you" email. */
export function shareMessage(ownerName: string): string {
  const who = ownerName.trim() || 'Someone';
  return `${who} shared their HeirFolder vault with you, so you have it if your family ever needs it. ` +
    `To open it, install HeirFolder from ${KINFOLIO_HOME} and choose "Open a vault shared with me". ` +
    `You'll need the family passphrase ${who} gave you. HeirFolder keeps a copy in your own Google Drive.`;
}
