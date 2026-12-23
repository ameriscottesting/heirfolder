import { randomUUID } from 'node:crypto';
import { IMPORT_COLUMNS, toCsv, type ImportKind } from '../../src/shared/import';
import type { AssetInput, ContactInput, DocumentInput, GuideStepInput } from '../../src/shared/types';
import { buildDemoVault } from '../../src/core/demo-data';
import { createVaultFile } from '../../src/server/crypto';
import { TEST_TODAY } from '../support/constants';

/** A short unique suffix so parallel tests never collide on names. */
export const uid = () => randomUUID().slice(0, 8);

/** A valid asset with sensible defaults. Override only what the test cares about. */
export function buildAsset(overrides: Partial<AssetInput> = {}): AssetInput {
  return {
    name: `Test account ${uid()}`,
    category: 'bank_account',
    country: 'US',
    institution: 'Test Bank',
    currency: 'USD',
    valueMinor: 100_000,
    valuedOn: TEST_TODAY,
    ownership: 'sole',
    ownershipPercent: 100,
    coOwners: '',
    reference: 'ending 1234',
    address: '',
    beneficiaries: '',
    howToClaim: 'Call the bank.',
    contactIds: [],
    documentIds: [],
    securedAgainstId: null,
    notes: '',
    status: 'active',
    lastReviewedOn: TEST_TODAY,
    ...overrides,
  };
}

export function buildContact(overrides: Partial<ContactInput> = {}): ContactInput {
  return {
    name: `Test Contact ${uid()}`,
    role: 'lawyer',
    organisation: 'Test & Co',
    country: 'UK',
    phone: '+44 20 0000 0000',
    email: 'test@example.com',
    languages: 'English',
    notes: '',
    ...overrides,
  };
}

export function buildDocument(overrides: Partial<DocumentInput> = {}): DocumentInput {
  return {
    title: `Test document ${uid()}`,
    type: 'deed',
    country: 'US',
    location: 'Test drawer',
    needsApostille: false,
    notes: '',
    ...overrides,
  };
}

export function buildStep(overrides: Partial<GuideStepInput> = {}): GuideStepInput {
  return { order: 90, title: `Test step ${uid()}`, detail: 'Test details.', contactId: null, ...overrides };
}

/** Seed data ids from src/core/demo-data.ts that tests may read but must never change. */
export const SEED = {
  ukFlat: 'asset-uk-flat',
  ukMortgage: 'asset-uk-mortgage',
  ukPension: 'asset-uk-pension',
  usLife: 'asset-us-life',
  coApartment: 'asset-co-apartment',
  ukLawyer: 'contact-lawyer-uk',
  coNotary: 'contact-notary-co',
  ukWill: 'doc-will-uk',
} as const;

/** A valid new profile with a unique name and its own passphrases. */
export function buildProfile(overrides: Partial<{ name: string; ownerPassphrase: string; familyPassphrase: string }> = {}) {
  const id = uid();
  return {
    name: `Test Profile ${id}`,
    ownerPassphrase: `owner-passphrase-${id}`,
    familyPassphrase: `family-passphrase-${id}`,
    ...overrides,
  };
}

/**
 * A vault file as HeirFolder saved them before each family member could have a passphrase
 * (version 1): two key slots with no ids, and no keyring. Holds the fictional demo data.
 */
export async function buildVersion1Vault(passphrases: { ownerPassphrase: string; familyPassphrase: string }): Promise<string> {
  const { file } = await createVaultFile(
    JSON.stringify(buildDemoVault()),
    { owner: passphrases.ownerPassphrase, nextOfKin: passphrases.familyPassphrase },
    { name: 'scrypt', N: 1024, r: 8, p: 1 },
  );
  const { keyring: _keyring, keySlots, ...rest } = file;
  return JSON.stringify({ ...rest, version: 1, keySlots: keySlots.map(({ id: _id, ...slot }) => slot) });
}

/** One spreadsheet row for the import, by column key. Blank columns are left out. */
export type ImportRowValues = Record<string, string>;

/** A valid asset row, unless overridden. */
export function buildImportRow(overrides: ImportRowValues = {}): ImportRowValues {
  return {
    name: `Imported account ${uid()}`,
    category: 'Bank account',
    country: 'US',
    value: '1,000.00',
    valuedOn: TEST_TODAY,
    institution: 'Test Bank',
    reference: 'ending 1234',
    ...overrides,
  };
}

/** A valid contact row, unless overridden. */
export function buildContactRow(overrides: ImportRowValues = {}): ImportRowValues {
  return {
    name: `Imported Contact ${uid()}`,
    role: 'Lawyer',
    organisation: 'Test & Co',
    country: 'UK',
    phone: '+44 20 0000 0000',
    email: 'test@example.com',
    languages: 'English',
    ...overrides,
  };
}

/** A valid document row, unless overridden. */
export function buildDocumentRow(overrides: ImportRowValues = {}): ImportRowValues {
  return { title: `Imported document ${uid()}`, type: 'Deed', country: 'US', location: 'Test drawer', needsApostille: 'No', ...overrides };
}

/** A CSV file with the template's headings for that kind and the given rows, as a spreadsheet app would save it. */
export function buildImportCsv(
  rows: ImportRowValues[],
  { kind = 'assets', columns }: { kind?: ImportKind; columns?: readonly string[] } = {},
): string {
  const all = IMPORT_COLUMNS[kind];
  const keys = columns ?? all.map((c) => c.key);
  const headers = keys.map((key) => all.find((c) => c.key === key)!.header);
  return toCsv([headers, ...rows.map((row) => keys.map((key) => row[key] ?? ''))]);
}

/** A valid family guide step row, unless overridden. Order is left blank (numbered after the rest). */
export function buildStepRow(overrides: ImportRowValues = {}): ImportRowValues {
  return { title: `Imported step ${uid()}`, detail: 'Do this first.', ...overrides };
}
