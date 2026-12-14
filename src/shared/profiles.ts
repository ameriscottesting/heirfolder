import type { FieldErrors } from './validation.js';

/** A profile as anyone can see it before signing in: just a name on a tile. */
export interface ProfileInfo {
  id: string;
  name: string;
}

export interface NewProfileInput {
  name: string;
  ownerPassphrase: string;
  familyPassphrase: string;
  /** The currency totals are shown in, e.g. "EUR". Leave out for USD. */
  currency?: string;
  /** How amounts are written ("dot", "comma" or "space"). Leave out for "dot". */
  numberStyle?: string;
}

export const MAX_PROFILE_NAME_LENGTH = 60;
/** The shortest passphrase a vault accepts. Shared so the browser can check it too. */
export const MIN_PASSPHRASE_LENGTH = 12;

/** Checks a profile name. `otherNames` are the names of every other profile. */
export function validateProfileName(value: unknown, otherNames: string[]): string | null {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) return 'Enter a name for the profile';
  if (name.length > MAX_PROFILE_NAME_LENGTH) return `Keep the name to ${MAX_PROFILE_NAME_LENGTH} characters or fewer`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'The name contains characters that are not allowed';
  if (otherNames.some((n) => n.toLowerCase() === name.toLowerCase())) return 'There is already a profile with this name';
  return null;
}

/** Adding a profile from a vault file made elsewhere (say, copied from the PC to a phone). */
export interface ImportVaultInput {
  /** The name for its tile. */
  name: string;
  /** Either of the vault's passphrases: it must open the file. */
  passphrase: string;
  /** The vault file's text. */
  vault: string;
}

/**
 * Deleting a profile deletes its vault, so it takes two things a passer-by at an unlocked
 * computer wouldn't have or wouldn't do by accident: the owner's passphrase, typed again,
 * and the profile's name, typed exactly (spaces at the ends and letter case are forgiven).
 */
export interface DeleteProfileInput {
  ownerPassphrase: string;
  confirmName: string;
}

export function confirmsName(typed: unknown, name: string): boolean {
  return typeof typed === 'string' && typed.trim().toLowerCase() === name.trim().toLowerCase();
}

/** Checks a "create a profile" form. `existingNames` are the names already on the launch screen. */
export function validateNewProfile(input: Record<string, unknown>, existingNames: string[]): FieldErrors {
  const e: FieldErrors = {};
  const nameError = validateProfileName(input.name, existingNames);
  if (nameError) e.name = nameError;
  const owner = input.ownerPassphrase;
  const family = input.familyPassphrase;
  if (typeof owner !== 'string' || owner.length < MIN_PASSPHRASE_LENGTH) {
    e.ownerPassphrase = `Use at least ${MIN_PASSPHRASE_LENGTH} characters`;
  }
  if (typeof family !== 'string' || family.length < MIN_PASSPHRASE_LENGTH) {
    e.familyPassphrase = `Use at least ${MIN_PASSPHRASE_LENGTH} characters`;
  } else if (family === owner) {
    e.familyPassphrase = 'Must be different from your own passphrase';
  }
  return e;
}

/** Turns a display name into a safe, readable id that is also used as the vault's file name. */
export function profileSlug(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'profile';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The letters on a profile tile: "Eric Ouellette" -> "EO", "Demo" -> "D". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => Array.from(w)[0] ?? '').join('').toUpperCase();
}
