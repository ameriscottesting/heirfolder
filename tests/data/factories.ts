import { randomUUID } from 'node:crypto';
import type { AssetInput, ContactInput, DocumentInput } from '../../src/shared/types';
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

/** Seed data ids from src/server/demo-data.ts that tests may read but must never change. */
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
