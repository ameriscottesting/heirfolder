import type { Asset, VaultData } from '../shared/types.js';

/**
 * Entirely fictional sample data. Used for the demo vault and as the starting point for
 * every automated test run. Never put real details in this file — it is committed to Git.
 */

const base: Omit<Asset, 'id' | 'name' | 'category' | 'country' | 'institution' | 'currency' | 'valueMinor'> = {
  valuedOn: '2026-11-15',
  ownership: 'sole',
  ownershipPercent: 100,
  coOwners: '',
  reference: '',
  address: '',
  beneficiaries: '',
  howToClaim: '',
  contactIds: [],
  documentIds: [],
  securedAgainstId: null,
  notes: '',
  status: 'active',
  lastReviewedOn: '2026-11-15',
};

export function buildDemoVault(): VaultData {
  return {
    schemaVersion: 1,
    settings: {
      ownerName: 'Alex Morgan',
      reportingCurrency: 'USD',
      reviewIntervalDays: 180,
      rateMaxAgeDays: 30,
    },
    rates: { asOf: '2026-11-28', usdTo: { USD: '1', GBP: '0.79', COP: '4000' } },
    contacts: [
      {
        id: 'contact-lawyer-uk', name: 'Priya Shah', role: 'lawyer', organisation: 'Shah & Partners Solicitors',
        country: 'UK', phone: '+44 20 7946 0000', email: 'priya@example.co.uk', languages: 'English',
        notes: 'Holds the original UK will. Handles probate in England & Wales.',
      },
      {
        id: 'contact-notary-co', name: 'Andrés Restrepo', role: 'lawyer', organisation: 'Notaría 25 de Medellín',
        country: 'CO', phone: '+57 604 000 0000', email: 'arestrepo@example.co', languages: 'Spanish',
        notes: 'Handles the Colombian sucesión. Speaks Spanish only — bring a translator.',
      },
      {
        id: 'contact-accountant-us', name: 'Dana Whitfield', role: 'accountant', organisation: 'Whitfield CPA',
        country: 'US', phone: '+1 555 010 0000', email: 'dana@example.com', languages: 'English, Spanish',
        notes: 'Files US federal and state returns, including FBAR for foreign accounts.',
      },
    ],
    documents: [
      {
        id: 'doc-will-uk', title: 'Last will and testament (England & Wales)', type: 'will', country: 'UK',
        location: 'Original held by Shah & Partners. Copy in the fireproof box, home office.',
        needsApostille: false, notes: 'Covers UK assets only.',
      },
      {
        id: 'doc-will-co', title: 'Testamento (Colombia)', type: 'will', country: 'CO',
        location: 'Registered at Notaría 25 de Medellín.', needsApostille: true,
        notes: 'Covers Colombian assets only.',
      },
      {
        id: 'doc-deed-medellin', title: 'Escritura — Medellín apartment', type: 'deed', country: 'CO',
        location: 'Fireproof box, home office (folder "Colombia").', needsApostille: false, notes: '',
      },
    ],
    assets: [
      {
        ...base, id: 'asset-us-checking', name: 'Everyday checking', category: 'bank_account', country: 'US',
        institution: 'Harbor National Bank', currency: 'USD', valueMinor: 1_250_000, reference: 'ending 4821',
        beneficiaries: 'Payable-on-death: spouse', ownership: 'joint', ownershipPercent: 50, coOwners: 'Spouse',
        howToClaim: 'Joint account — passes to the surviving owner. Call the bank with the death certificate.',
      },
      {
        ...base, id: 'asset-us-401k', name: '401(k) retirement plan', category: 'pension', country: 'US',
        institution: 'Summit Retirement Services', currency: 'USD', valueMinor: 18_500_000, reference: 'plan 0042',
        beneficiaries: 'Spouse (primary), sister (contingent)', contactIds: ['contact-accountant-us'],
        howToClaim: 'Beneficiary claims directly with the plan administrator. Not covered by the will.',
      },
      {
        ...base, id: 'asset-uk-flat', name: 'Manchester flat', category: 'property', country: 'UK',
        institution: 'HM Land Registry', currency: 'GBP', valueMinor: 24_000_000, reference: 'title MAN-0000',
        address: '12 Example Street, Manchester', contactIds: ['contact-lawyer-uk'], documentIds: ['doc-will-uk'],
        howToClaim: 'Passes under the UK will. Solicitor applies for probate, then transfers or sells.',
      },
      {
        ...base, id: 'asset-uk-mortgage', name: 'Manchester flat mortgage', category: 'mortgage', country: 'UK',
        institution: 'Pennine Building Society', currency: 'GBP', valueMinor: 9_000_000, reference: 'ending 7730',
        securedAgainstId: 'asset-uk-flat', contactIds: ['contact-lawyer-uk'],
        howToClaim: 'Paid off from the sale of the flat, or taken over by whoever inherits it.',
      },
      {
        ...base, id: 'asset-uk-pension', name: 'Workplace pension', category: 'pension', country: 'UK',
        institution: 'Albion Pensions', currency: 'GBP', valueMinor: 6_200_000, reference: 'member 5519',
        beneficiaries: 'Expression of wish: spouse', lastReviewedOn: '2025-03-01',
        howToClaim: 'Call Albion Pensions. Trustees decide, guided by the expression-of-wish form.',
      },
      {
        ...base, id: 'asset-co-apartment', name: 'Medellín apartment', category: 'property', country: 'CO',
        institution: 'Oficina de Registro de Instrumentos Públicos', currency: 'COP', valueMinor: 65_000_000_000,
        address: 'El Poblado, Medellín', contactIds: ['contact-notary-co'],
        documentIds: ['doc-will-co', 'doc-deed-medellin'],
        howToClaim: 'Sucesión through the notary. Documents from other countries need an apostille and translation.',
      },
      {
        ...base, id: 'asset-co-savings', name: 'Cuenta de ahorros', category: 'savings', country: 'CO',
        institution: 'Banco Andino', currency: 'COP', valueMinor: 2_400_000_000, reference: 'ending 0193',
        contactIds: ['contact-notary-co'],
        howToClaim: 'Released by the bank once the notary completes the sucesión.',
      },
      {
        ...base, id: 'asset-us-life', name: 'Term life insurance', category: 'insurance', country: 'US',
        institution: 'Keystone Life', currency: 'USD', valueMinor: 50_000_000, reference: 'policy ending 3310',
        beneficiaries: 'Spouse', valuedOn: '2026-01-10', lastReviewedOn: '2026-01-10',
        howToClaim: 'Call Keystone Life claims with the policy number and death certificate. Pays out in ~30 days.',
        notes: 'Value shown is the death benefit.',
      },
    ],
    guideSteps: [
      {
        id: 'step-1', order: 1, title: 'Get certified copies of the death certificate',
        detail: 'Ask for at least 10 certified copies. Colombia will need an apostilled copy.', contactId: null,
      },
      {
        id: 'step-2', order: 2, title: 'Call the UK solicitor',
        detail: 'Priya holds the UK will and will start probate for the Manchester flat.',
        contactId: 'contact-lawyer-uk',
      },
      {
        id: 'step-3', order: 3, title: 'Call the Colombian notary',
        detail: 'Andrés handles the Colombian estate. He speaks Spanish only.', contactId: 'contact-notary-co',
      },
    ],
  };
}

export const DEMO_PASSPHRASES = {
  owner: 'demo-owner-passphrase',
  nextOfKin: 'demo-family-passphrase',
} as const;
