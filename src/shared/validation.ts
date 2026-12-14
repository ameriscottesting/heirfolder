import {
  ASSET_CATEGORIES,
  CONTACT_ROLES,
  DOCUMENT_TYPES,
  OWNERSHIP_TYPES,
  type AssetInput,
  type ContactInput,
  type DocumentInput,
  type GuideStepInput,
} from './types.js';
import { isCountryCode, isCurrencyCode } from './world.js';

/** Field name → human-readable problem. An empty object means valid. */
export type FieldErrors = Record<string, string>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

function text(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length <= max;
}

export function validateAsset(input: Partial<AssetInput>, today: string): FieldErrors {
  const e: FieldErrors = {};
  if (typeof input.name !== 'string' || input.name.trim() === '') e.name = 'Name is required';
  else if (input.name.length > 120) e.name = 'Name must be 120 characters or fewer';
  if (!oneOf(ASSET_CATEGORIES, input.category)) e.category = 'Choose a category';
  if (!isCountryCode(input.country)) e.country = 'Choose a country';
  if (!isCurrencyCode(input.currency)) e.currency = 'Choose a currency';
  if (!oneOf(OWNERSHIP_TYPES, input.ownership)) e.ownership = 'Choose an ownership type';
  if (!Number.isSafeInteger(input.valueMinor) || (input.valueMinor as number) < 0) {
    e.valueMinor = 'Enter a value of zero or more';
  }
  const pct = input.ownershipPercent;
  if (typeof pct !== 'number' || !(pct > 0 && pct <= 100) || Math.round(pct * 100) !== pct * 100) {
    e.ownershipPercent = 'Your share must be between 0.01 and 100';
  } else if (input.ownership === 'sole' && pct !== 100) {
    e.ownershipPercent = 'Sole ownership must be 100%';
  }
  if ((input.ownership === 'joint' || input.ownership === 'trust') && !input.coOwners?.trim()) {
    e.coOwners = 'Say who else owns this';
  }
  for (const field of ['valuedOn', 'lastReviewedOn'] as const) {
    if (!isValidDate(input[field])) e[field] = 'Enter a valid date';
    else if (input[field]! > today) e[field] = 'Date cannot be in the future';
  }
  for (const [field, max] of [
    ['institution', 120],
    ['coOwners', 200],
    ['reference', 60],
    ['address', 300],
    ['beneficiaries', 300],
    ['howToClaim', 4000],
    ['notes', 4000],
  ] as const) {
    if (!text(input[field], max)) e[field] = `Must be text of ${max} characters or fewer`;
  }
  if (input.reference && /\d{9,}/.test(input.reference.replace(/[\s-]/g, ''))) {
    e.reference = 'Store only the last 4 digits, not the full number';
  }
  if (!oneOf(['active', 'closed'] as const, input.status)) e.status = 'Choose a status';
  if (!Array.isArray(input.contactIds) || !input.contactIds.every((id) => typeof id === 'string')) {
    e.contactIds = 'Invalid contacts';
  }
  if (!Array.isArray(input.documentIds) || !input.documentIds.every((id) => typeof id === 'string')) {
    e.documentIds = 'Invalid documents';
  }
  if (input.securedAgainstId !== null && typeof input.securedAgainstId !== 'string') {
    e.securedAgainstId = 'Invalid linked asset';
  }
  return e;
}

export function validateContact(input: Partial<ContactInput>): FieldErrors {
  const e: FieldErrors = {};
  if (typeof input.name !== 'string' || input.name.trim() === '') e.name = 'Name is required';
  if (!oneOf(CONTACT_ROLES, input.role)) e.role = 'Choose a role';
  if (!isCountryCode(input.country)) e.country = 'Choose a country';
  if (input.email && !EMAIL.test(input.email)) e.email = 'Enter a valid email address';
  if (!input.email?.trim() && !input.phone?.trim()) e.phone = 'Add a phone number or email';
  for (const field of ['organisation', 'phone', 'email', 'languages', 'notes'] as const) {
    if (!text(input[field] ?? '', 1000)) e[field] = 'Too long';
  }
  return e;
}

export function validateDocument(input: Partial<DocumentInput>): FieldErrors {
  const e: FieldErrors = {};
  if (typeof input.title !== 'string' || input.title.trim() === '') e.title = 'Title is required';
  if (!oneOf(DOCUMENT_TYPES, input.type)) e.type = 'Choose a document type';
  if (!isCountryCode(input.country)) e.country = 'Choose a country';
  if (typeof input.location !== 'string' || input.location.trim() === '') {
    e.location = 'Say where the original is kept';
  }
  if (typeof input.needsApostille !== 'boolean') e.needsApostille = 'Must be yes or no';
  return e;
}

export function validateGuideStep(input: Partial<GuideStepInput>): FieldErrors {
  const e: FieldErrors = {};
  if (typeof input.title !== 'string' || input.title.trim() === '') e.title = 'Title is required';
  if (!Number.isInteger(input.order) || (input.order as number) < 1) e.order = 'Order must be 1 or more';
  if (!text(input.detail, 4000)) e.detail = 'Detail is required';
  return e;
}
