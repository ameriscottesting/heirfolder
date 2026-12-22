/**
 * HeirFolder data model.
 *
 * Everything a next of kin needs to find, value and claim what you own,
 * across countries and currencies. See docs/DATA-MODEL.md for the reasoning
 * behind each field.
 */

/**
 * An ISO 4217 currency code, e.g. "USD", "EUR", "JPY". HeirFolder accepts every current currency;
 * see world.ts for the list, names and decimal places.
 */
export type Currency = string;

/**
 * An ISO 3166-1 alpha-2 country code, e.g. "US", "CO", "FR". The United Kingdom is "UK".
 * See world.ts for the list and names.
 */
export type Country = string;

/** What kind of thing an item is. Liabilities reduce net worth. */
export const ASSET_CATEGORIES = [
  'bank_account',
  'savings',
  'investment',
  'pension',
  'property',
  'insurance',
  'vehicle',
  'business',
  'other_asset',
  'mortgage',
  'loan',
  'credit_card',
] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

export const LIABILITY_CATEGORIES: readonly AssetCategory[] = ['mortgage', 'loan', 'credit_card'];

export const CATEGORY_LABELS: Record<AssetCategory, string> = {
  bank_account: 'Bank account',
  savings: 'Savings',
  investment: 'Investment',
  pension: 'Pension',
  property: 'Property',
  insurance: 'Life insurance',
  vehicle: 'Vehicle',
  business: 'Business interest',
  other_asset: 'Other asset',
  mortgage: 'Mortgage',
  loan: 'Loan',
  credit_card: 'Credit card',
};

export const OWNERSHIP_TYPES = ['sole', 'joint', 'trust', 'company'] as const;
export type OwnershipType = (typeof OWNERSHIP_TYPES)[number];

export type ItemStatus = 'active' | 'closed';

export interface Asset {
  id: string;
  /** Plain-language name, e.g. "Chase checking" or "Medellín apartment". */
  name: string;
  category: AssetCategory;
  country: Country;
  /** Bank, pension provider, insurer, land registry, etc. */
  institution: string;
  currency: Currency;
  /** Current value in ISO 4217 minor units (cents, pence, centavos; whole yen; fils for KWD). Liabilities are stored as positive amounts owed. */
  valueMinor: number;
  /** When the value above was last checked (YYYY-MM-DD). */
  valuedOn: string;
  ownership: OwnershipType;
  /** Your share, 1–100. A joint account at 50% counts half toward your net worth. */
  ownershipPercent: number;
  /** Who else owns it, for joint/trust/company ownership. */
  coOwners: string;
  /** Account, policy, plan or title number. Store only what's needed to identify it (e.g. last 4 digits). */
  reference: string;
  /** Property address or branch address. */
  address: string;
  /** Who is named to receive this on death, if anyone (pensions, insurance, TOD/POD accounts). */
  beneficiaries: string;
  /** Step-by-step: what your next of kin must do to claim, close or transfer this. */
  howToClaim: string;
  /** Who to call about this item. */
  contactIds: string[];
  /** Documents that prove or explain this item. */
  documentIds: string[];
  /** For a mortgage or loan, the asset it is secured against. */
  securedAgainstId: string | null;
  notes: string;
  status: ItemStatus;
  /** When you last confirmed this record is accurate (YYYY-MM-DD). */
  lastReviewedOn: string;
}

export const CONTACT_ROLES = [
  'lawyer',
  'accountant',
  'financial_adviser',
  'executor',
  'bank',
  'pension_provider',
  'insurer',
  'property_manager',
  'employer',
  'family',
  'other',
] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];

export interface Contact {
  id: string;
  name: string;
  role: ContactRole;
  organisation: string;
  country: Country;
  phone: string;
  email: string;
  /** Languages they speak — useful when a Colombian notary only speaks Spanish. */
  languages: string;
  notes: string;
}

export const DOCUMENT_TYPES = [
  'will',
  'power_of_attorney',
  'deed',
  'policy',
  'statement',
  'identity',
  'marriage_certificate',
  'tax_return',
  'other',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export interface DocumentRecord {
  id: string;
  title: string;
  type: DocumentType;
  country: Country;
  /** Where the original is: "Fireproof box, home office" or "Google Drive › Estate › Deeds". */
  location: string;
  /** Does it need an apostille / certified translation to be used in another country? */
  needsApostille: boolean;
  notes: string;
}

/** The ordered "first things to do" list your next of kin sees first. */
export interface GuideStep {
  id: string;
  order: number;
  title: string;
  detail: string;
  contactId: string | null;
}

/**
 * How many units of each currency one US dollar buys, stored as decimal strings
 * to avoid floating-point drift (e.g. GBP "0.79", COP "4012.50"). USD is always "1".
 * Only the currencies you use need a rate; an item in a currency with no rate is
 * left out of totals and listed in NetWorthSummary.unconverted until you add one.
 */
export interface ExchangeRates {
  asOf: string;
  usdTo: Record<Currency, string>;
}

/**
 * How amounts are written: "dot" 1,234.56 (US, UK, Mexico…), "comma" 1.234,56 (Colombia, Spain,
 * Germany, Brazil…), "space" 1 234,56 (France, Sweden, Poland…). Used for showing amounts, typing
 * them and reading them from spreadsheets. Exchange rates are always written with a dot.
 */
export const NUMBER_STYLES = ['dot', 'comma', 'space'] as const;
export type NumberStyle = (typeof NUMBER_STYLES)[number];

export interface Settings {
  ownerName: string;
  reportingCurrency: Currency;
  /** Missing in vaults made before it existed, which means "dot". */
  numberStyle?: NumberStyle;
  /** Records not reviewed within this many days are flagged as out of date. */
  reviewIntervalDays: number;
  /** Rates older than this many days are flagged as stale. */
  rateMaxAgeDays: number;
}

export interface VaultData {
  schemaVersion: 1;
  settings: Settings;
  assets: Asset[];
  contacts: Contact[];
  documents: DocumentRecord[];
  guideSteps: GuideStep[];
  rates: ExchangeRates;
}

export type Role = 'owner' | 'nextOfKin';

export type AssetInput = Omit<Asset, 'id'>;
export type ContactInput = Omit<Contact, 'id'>;
export type DocumentInput = Omit<DocumentRecord, 'id'>;
export type GuideStepInput = Omit<GuideStep, 'id'>;

export interface CountryTotal {
  country: Country;
  assetsMinor: number;
  liabilitiesMinor: number;
}

export interface NetWorthSummary {
  reportingCurrency: Currency;
  assetsMinor: number;
  liabilitiesMinor: number;
  netWorthMinor: number;
  /** Life insurance death benefits: paid to beneficiaries, not part of net worth. */
  payoutsOnDeathMinor: number;
  byCountry: CountryTotal[];
  byCategory: { category: AssetCategory; totalMinor: number }[];
  /** Ids of active items whose lastReviewedOn is older than reviewIntervalDays. */
  needsReview: string[];
  ratesStale: boolean;
  ratesAsOf: string;
  /** Currencies used by active items (or for totals) that have no exchange rate yet. */
  missingRates: Currency[];
  /** Ids of active items left out of every total because their currency has no rate. */
  unconverted: string[];
}

/**
 * What happened the last time HeirFolder tried to fetch exchange rates automatically
 * (on owner sign-in, or from "Update rates now" in Settings).
 * - never:   no attempt yet since the app started.
 * - updated: newer rates were fetched and saved.
 * - current: the service's rates were not newer than the saved ones, so nothing changed.
 * - failed:  the fetch failed; the saved rates were kept.
 * - off:     automatic rates are turned off (KINFOLIO_RATES_URL=off).
 */
export interface RateUpdateStatus {
  state: 'never' | 'updated' | 'current' | 'failed' | 'off';
  /** When the last attempt finished (ISO date-time), or null. */
  checkedAt: string | null;
  /** The rate service's host name, e.g. "api.frankfurter.dev", or null when off. */
  source: string | null;
  /** A plain-language explanation, shown in Settings. */
  message: string;
  /** Currencies in use that the service has no rate for and that have no saved rate either. */
  missing?: string[];
}
