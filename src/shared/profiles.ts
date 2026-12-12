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
}

export const MAX_PROFILE_NAME_LENGTH = 60;
/** The shortest passphrase a vault accepts. Shared so the browser can check it too. */
export const MIN_PASSPHRASE_LENGTH = 12;

/** Checks a "create a profile" form. `existingNames` are the names already on the launch screen. */
export function validateNewProfile(input: Record<string, unknown>, existingNames: string[]): FieldErrors {
  const e: FieldErrors = {};
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) e.name = 'Enter a name for the profile';
  else if (name.length > MAX_PROFILE_NAME_LENGTH) e.name = `Keep the name to ${MAX_PROFILE_NAME_LENGTH} characters or fewer`;
  // eslint-disable-next-line no-control-regex
  else if (/[\u0000-\u001f\u007f]/.test(name)) e.name = 'The name contains characters that are not allowed';
  else if (existingNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
    e.name = 'There is already a profile with this name';
  }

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
