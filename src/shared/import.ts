import { CsvError, parseCsv, toCsv, type CsvRecord } from './csv.js';
import { numberStyleExample, parseAmount } from './money.js';
import { isLiability } from './summary.js';
import {
  ASSET_CATEGORIES,
  CATEGORY_LABELS,
  CONTACT_ROLES,
  DOCUMENT_TYPES,
  OWNERSHIP_TYPES,
  type Asset,
  type AssetCategory,
  type AssetInput,
  type Contact,
  type ContactInput,
  type ContactRole,
  type Country,
  type Currency,
  type DocumentInput,
  type DocumentRecord,
  type DocumentType,
  type GuideStep,
  type GuideStepInput,
  type NumberStyle,
  type OwnershipType,
} from './types.js';
import { validateAsset, validateContact, validateDocument, validateGuideStep } from './validation.js';
import { COUNTRY_LIST, currencyInfo, isCurrencyCode, localCurrency, minorDigits } from './world.js';

export { CsvError, parseCsv, toCsv } from './csv.js';

/**
 * Importing assets and debts, contacts and documents from a spreadsheet saved as CSV.
 *
 * Why CSV and not .xlsx: every spreadsheet app (Excel, Google Sheets, Numbers, LibreOffice) can save
 * CSV, and reading it needs no dependencies. Reading .xlsx would mean unzipping and parsing XML by hand.
 *
 * Each kind of record has its own template. The flow is always preview first, then commit. Both run
 * the same checks here. By default the commit is all-or-nothing: if any row has a problem, nothing is
 * imported. The owner can instead choose to import only the rows that are ready and skip the rest
 * (`skipInvalid`); the skipped rows can be downloaded, fixed and imported on their own.
 *
 * Items refer to each other by name: an asset names its contacts, its documents and (for a debt) what
 * it's secured against, and a guide step names a contact. So names must be unique, and contacts and
 * documents are imported first. IMPORT_ORDER is the order the import pages recommend.
 */

/** More rows than anyone needs for a personal register, and a cap on how much work one request can cause. */
export const IMPORT_MAX_ROWS = 500;

export const IMPORT_KINDS = ['assets', 'contacts', 'documents', 'steps'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Contacts and documents first (others name them), then assets, then the guide's steps. */
export const IMPORT_ORDER: readonly ImportKind[] = ['contacts', 'documents', 'assets', 'steps'];

/** Where each kind is kept in the vault. */
export const IMPORT_VAULT_KEY = { assets: 'assets', contacts: 'contacts', documents: 'documents', steps: 'guideSteps' } as const;

export interface ImportItems {
  assets: AssetInput;
  contacts: ContactInput;
  documents: DocumentInput;
  steps: GuideStepInput;
}
export type ImportItem = ImportItems[ImportKind];

export interface ImportColumn {
  key: string;
  /** The heading in the template, and the name used in error messages. */
  header: string;
  required: boolean;
  /** What to put in it. Shown on the import screen. */
  help: string;
  /** Other headings that mean the same column (compared without case, spaces or punctuation). */
  aliases?: string[];
}

/** What the import needs to know about the vault as it is now. */
export interface ImportVault {
  assets: readonly Pick<Asset, 'id' | 'name' | 'category'>[];
  contacts: readonly Pick<Contact, 'id' | 'name'>[];
  documents: readonly Pick<DocumentRecord, 'id' | 'title'>[];
  /** Optional, so callers that only import other kinds needn't pass it. */
  guideSteps?: readonly Pick<GuideStep, 'id' | 'title' | 'order'>[];
  /** How amounts in the file are written; the dot style (1,234.56) when left out. */
  settings?: { numberStyle?: NumberStyle };
}

type Values = Record<string, string>;
type Errors = Record<string, string>;

interface KindSpec<K extends ImportKind> {
  /** "item", "contact", "document": for messages. */
  noun: string;
  columns: readonly ImportColumn[];
  /** The column that names each row. It must be unique, and rows where it starts with "#" are skipped. */
  nameColumn: string;
  fileName: string;
  /** Names already taken in the vault. */
  existingNames: (vault: ImportVault) => string[];
  readRow: (values: Values, today: string, vault: ImportVault) => { item: ImportItems[K]; errors: Errors };
  examples: Values[];
}

// ─── Reading values ───────────────────────────────────────────────────────────

/** "Your share %" → "yourshare". Headings match whatever the case, spacing or punctuation. */
export function normaliseHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const lookupKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const nameKey = (name: string) => name.trim().toLowerCase();
const humanise = (code: string) => code.replace(/_/g, ' ');

/** A lookup from codes and their plain-language labels (plus any extra spellings) to codes. */
function lookup<T extends string>(codes: readonly T[], label: (code: T) => string, extra: Record<string, T> = {}): Map<string, T> {
  const map = new Map<string, T>();
  for (const code of codes) {
    map.set(lookupKey(code), code);
    map.set(lookupKey(label(code)), code);
  }
  for (const [spelling, code] of Object.entries(extra)) map.set(lookupKey(spelling), code);
  return map;
}

const CATEGORY_LOOKUP = lookup(ASSET_CATEGORIES, (c) => CATEGORY_LABELS[c]);
const ROLE_LOOKUP = lookup(CONTACT_ROLES, humanise, {
  solicitor: 'lawyer', attorney: 'lawyer', notary: 'lawyer', notario: 'lawyer', abogado: 'lawyer',
  'financial advisor': 'financial_adviser', adviser: 'financial_adviser', advisor: 'financial_adviser',
  cpa: 'accountant', contador: 'accountant', pension: 'pension_provider', insurance: 'insurer',
});
const DOCUMENT_TYPE_LOOKUP = lookup(DOCUMENT_TYPES, humanise, {
  'title deed': 'deed', deeds: 'deed', escritura: 'deed', 'insurance policy': 'policy', 'bank statement': 'statement',
  passport: 'identity', id: 'identity', 'lasting power of attorney': 'power_of_attorney', poa: 'power_of_attorney',
  testamento: 'will', 'tax return': 'tax_return',
});
/** Country codes, English names, and the other spellings people commonly type. */
const COUNTRY_LOOKUP = (() => {
  const map = new Map<string, Country>();
  for (const { code, name } of COUNTRY_LIST) {
    map.set(lookupKey(code), code);
    map.set(lookupKey(name), code);
    if (name.includes('&')) map.set(lookupKey(name.replace(/&/g, 'and')), code);
    if (name.startsWith('St. ')) map.set(lookupKey(`Saint ${name.slice(4)}`), code);
  }
  const extra: Record<string, Country> = {
    usa: 'US', 'united states of america': 'US', america: 'US',
    gb: 'UK', gbr: 'UK', 'great britain': 'UK', britain: 'UK', england: 'UK', scotland: 'UK', wales: 'UK', 'northern ireland': 'UK',
    col: 'CO', mexico: 'MX', 'méxico': 'MX', españa: 'ES', espana: 'ES', deutschland: 'DE', brasil: 'BR', turkey: 'TR',
    'czech republic': 'CZ', holland: 'NL', 'the netherlands': 'NL', 'south korea': 'KR', korea: 'KR', 'ivory coast': 'CI',
    "cote d'ivoire": 'CI', "côte d'ivoire": 'CI', 'cape verde': 'CV', 'cabo verde': 'CV', burma: 'MM', swaziland: 'SZ',
    'east timor': 'TL', 'vatican': 'VA', 'holy see': 'VA', 'uae': 'AE', 'russian federation': 'RU', 'viet nam': 'VN',
    'drc': 'CD', 'democratic republic of the congo': 'CD', 'republic of the congo': 'CG', 'macau': 'MO',
  };
  for (const [spelling, code] of Object.entries(extra)) map.set(lookupKey(spelling), code);
  return map;
})();

function readCountry(raw: string, errors: Errors): Country | undefined {
  const country = COUNTRY_LOOKUP.get(lookupKey(raw));
  if (!country) {
    errors.country = raw
      ? `"${raw}" isn't a country HeirFolder recognises. Use its 2-letter code (e.g. FR) or English name (e.g. France).`
      : 'Country is required';
  }
  return country;
}

function readChoice<T extends string>(raw: string, map: Map<string, T>, column: string, what: string, help: string, errors: Errors): T | undefined {
  const value = map.get(lookupKey(raw));
  if (!value) errors[column] = raw ? `"${raw}" isn't a ${what} HeirFolder knows. ${help}` : `${what.charAt(0).toUpperCase()}${what.slice(1)} is required`;
  return value;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function readDate(raw: string, today: string): { value: string } | { error: string } {
  if (raw === '') return { value: today };
  if (ISO_DATE.test(raw)) return { value: raw };
  const hint = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(raw) ? ' Your spreadsheet app may have changed it to your local format.' : '';
  return { error: `Use the date format YYYY-MM-DD, e.g. 2026-11-30.${hint}` };
}

/** "Priya Shah; Andrés Restrepo" → ["Priya Shah", "Andrés Restrepo"]. A line break also separates names. */
function splitList(raw: string): string[] {
  const seen = new Set<string>();
  return raw.split(/[;\n]/).map((s) => s.trim()).filter((s) => s && !seen.has(nameKey(s)) && seen.add(nameKey(s)));
}

/** Turn names into the ids of items already in the vault, with one message for any that don't match exactly one. */
function linkByName(raw: string, items: readonly { id: string; label: string }[], noun: string, plural: string): { ids: string[]; error?: string } {
  const ids: string[] = [];
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const name of splitList(raw)) {
    const matches = items.filter((i) => nameKey(i.label) === nameKey(name));
    if (matches.length === 1) ids.push(matches[0].id);
    else (matches.length ? ambiguous : missing).push(`"${name}"`);
  }
  if (missing.length) {
    return { ids, error: `No ${missing.length === 1 ? noun : plural} called ${missing.join(', ')} in HeirFolder. Import or add ${plural} first, then this file.` };
  }
  if (ambiguous.length) return { ids, error: `More than one ${noun} is called ${ambiguous.join(', ')}` };
  return { ids };
}

/** Apply the form's own validation and keep each message on its column. A problem found while reading wins. */
function mergeValidation(errors: Errors, validation: Record<string, string>, columns: readonly ImportColumn[], fieldToColumn: Record<string, string> = {}): void {
  for (const [field, message] of Object.entries(validation)) {
    const key = fieldToColumn[field] ?? field;
    if (columns.some((c) => c.key === key) && !errors[key]) errors[key] = message;
  }
}

// ─── Assets and debts ─────────────────────────────────────────────────────────

const ASSET_COLUMNS: readonly ImportColumn[] = [
  { key: 'name', header: 'Name', required: true, help: 'Something your family will recognise. Must be unique.' },
  { key: 'category', header: 'Type', required: true, aliases: ['category'], help: `One of: ${ASSET_CATEGORIES.map((c) => CATEGORY_LABELS[c]).join(', ')}.` },
  { key: 'country', header: 'Country', required: true, help: 'A 2-letter code (US, UK, FR) or the English name (United States, France).' },
  { key: 'currency', header: 'Currency', required: false, help: "A 3-letter code such as USD, EUR or JPY. Leave blank for the country's own currency." },
  { key: 'value', header: 'Value', required: true, aliases: ['amount', 'current value'], help: 'e.g. 1,234.56 (no decimals for currencies like JPY). For debts, the amount still owed (no minus sign).' },
  { key: 'valuedOn', header: 'Value checked on', required: false, aliases: ['valued on', 'value date'], help: 'YYYY-MM-DD. Blank means today.' },
  { key: 'institution', header: 'Institution', required: false, help: 'Bank, pension provider, insurer or registry.' },
  { key: 'ownership', header: 'Ownership', required: false, help: 'Sole, Joint, Trust or Company. Blank means Sole.' },
  { key: 'ownershipPercent', header: 'Your share %', required: false, aliases: ['your share', 'share', 'ownership percent'], help: 'e.g. 50. Blank means 100 for sole ownership.' },
  { key: 'coOwners', header: 'Co-owners', required: false, help: 'Needed for Joint and Trust.' },
  { key: 'reference', header: 'Reference', required: false, aliases: ['last 4 digits'], help: 'Last 4 digits only, e.g. "ending 4821". Never the full number.' },
  { key: 'address', header: 'Address', required: false, help: 'For property, vehicles and businesses.' },
  { key: 'securedAgainst', header: 'Secured against', required: false, help: 'For a mortgage or loan: the exact name of the property it is secured on, already in HeirFolder or in this file.' },
  { key: 'beneficiaries', header: 'Beneficiaries', required: false, help: 'Who is named to receive this, if anyone.' },
  { key: 'howToClaim', header: 'How to claim', required: false, help: 'Written for your family: who to call, what they need.' },
  { key: 'contacts', header: 'Contacts', required: false, aliases: ['contact', 'who to contact'], help: 'Names of contacts already in HeirFolder, separated by ";". Import contacts first.' },
  { key: 'documents', header: 'Documents', required: false, aliases: ['document'], help: 'Titles of documents already in HeirFolder, separated by ";". Import documents first.' },
  { key: 'notes', header: 'Notes', required: false, help: '' },
  { key: 'status', header: 'Status', required: false, help: 'Active or Closed. Blank means Active.' },
  { key: 'lastReviewedOn', header: 'Last reviewed on', required: false, aliases: ['last reviewed'], help: 'YYYY-MM-DD. Blank means today.' },
];

function readAsset(values: Values, today: string, vault: ImportVault): { item: AssetInput; errors: Errors } {
  const get = (key: string) => (values[key] ?? '').trim();
  const errors: Errors = {};

  const category = readChoice(get('category'), CATEGORY_LOOKUP, 'category', 'type', ASSET_COLUMNS[1].help, errors);
  const country = readCountry(get('country'), errors);

  const currencyRaw = get('currency').toUpperCase();
  let currency: Currency | undefined;
  if (currencyRaw === '') {
    currency = country ? localCurrency(country) : undefined;
    if (country && !currency) errors.currency = 'Currency is required for this country';
  } else if (isCurrencyCode(currencyRaw)) currency = currencyRaw;
  else errors.currency = `"${get('currency')}" isn't a currency code HeirFolder recognises. Use a 3-letter code such as USD, EUR or JPY.`;

  const valueRaw = get('value');
  const style = vault.settings?.numberStyle ?? 'dot';
  const valueMinor = valueRaw === '' ? null : parseAmount(valueRaw, currency ?? 'USD', style);
  if (valueRaw === '') errors.value = 'Value is required';
  else if (valueMinor === null) {
    const digits = minorDigits(currency ?? 'USD');
    errors.value = /^\(.*\)$|^-|^-?\D*-/.test(valueRaw)
      ? 'Enter debts as a positive amount owed, without a minus sign'
      : digits === 0
        ? `Enter a whole amount like ${numberStyleExample(style, '120,000')} (${currencyInfo(currency!)?.name ?? currency} has no decimals)`
        : `Enter an amount like ${numberStyleExample(style, `1,234.${'56'.padEnd(digits, '0')}`)}`;
  }

  const ownershipRaw = get('ownership').toLowerCase();
  let ownership: OwnershipType | undefined;
  if (ownershipRaw === '') ownership = 'sole';
  else if ((OWNERSHIP_TYPES as readonly string[]).includes(ownershipRaw)) ownership = ownershipRaw as OwnershipType;
  else errors.ownership = `"${get('ownership')}" isn't an ownership type. Use Sole, Joint, Trust or Company.`;

  const shareRaw = get('ownershipPercent').replace(/\s*%$/, '');
  let ownershipPercent = NaN;
  if (shareRaw === '') {
    if (ownership === 'sole' || ownership === undefined) ownershipPercent = 100;
    else errors.ownershipPercent = `Enter your share for ${ownership} ownership, e.g. 50`;
  } else if (/^\d+(\.\d+)?$/.test(shareRaw)) ownershipPercent = Number(shareRaw);
  else errors.ownershipPercent = 'Enter your share as a number, e.g. 50';

  const statusRaw = get('status').toLowerCase();
  let status: AssetInput['status'] = 'active';
  if (statusRaw === 'closed') status = 'closed';
  else if (statusRaw !== '' && statusRaw !== 'active') errors.status = 'Use Active or Closed';

  const dates = { valuedOn: '', lastReviewedOn: '' };
  for (const key of ['valuedOn', 'lastReviewedOn'] as const) {
    const parsed = readDate(get(key), today);
    if ('error' in parsed) errors[key] = parsed.error;
    else dates[key] = parsed.value;
  }

  const contacts = linkByName(get('contacts'), vault.contacts.map((c) => ({ id: c.id, label: c.name })), 'contact', 'contacts');
  if (contacts.error) errors.contacts = contacts.error;
  const documents = linkByName(get('documents'), vault.documents.map((d) => ({ id: d.id, label: d.title })), 'document', 'documents');
  if (documents.error) errors.documents = documents.error;

  const item: AssetInput = {
    name: get('name'),
    category: category ?? ('' as AssetCategory),
    country: country ?? ('' as Country),
    institution: get('institution'),
    currency: currency ?? ('' as Currency),
    valueMinor: valueMinor ?? NaN,
    valuedOn: dates.valuedOn,
    ownership: ownership ?? ('' as OwnershipType),
    ownershipPercent,
    coOwners: get('coOwners'),
    reference: get('reference'),
    address: get('address'),
    beneficiaries: get('beneficiaries'),
    howToClaim: get('howToClaim'),
    contactIds: contacts.ids,
    documentIds: documents.ids,
    securedAgainstId: null,
    notes: get('notes'),
    status,
    lastReviewedOn: dates.lastReviewedOn,
  };
  mergeValidation(errors, validateAsset(item, today), ASSET_COLUMNS, { valueMinor: 'value', securedAgainstId: 'securedAgainst' });
  // A blank currency follows the country, so when the country is wrong, that's the only problem to report.
  if (currencyRaw === '' && !country) delete errors.currency;
  return { item, errors };
}

// ─── Contacts ─────────────────────────────────────────────────────────────────

const CONTACT_COLUMNS: readonly ImportColumn[] = [
  { key: 'name', header: 'Name', required: true, help: 'The person or office. Must be unique, so items can name it.' },
  { key: 'role', header: 'Role', required: true, help: `One of: ${CONTACT_ROLES.map(humanise).join(', ')}. "Solicitor" and "Notary" count as Lawyer.` },
  { key: 'organisation', header: 'Organisation', required: false, aliases: ['organization', 'company', 'firm'], help: 'Firm, bank or office.' },
  { key: 'country', header: 'Country', required: true, help: 'A 2-letter code (US, UK, FR) or the English name.' },
  { key: 'phone', header: 'Phone', required: false, aliases: ['telephone', 'phone number'], help: 'With the country code, e.g. +44 or +57. A phone number or an email is needed.' },
  { key: 'email', header: 'Email', required: false, aliases: ['email address', 'e-mail'], help: 'A phone number or an email is needed.' },
  { key: 'languages', header: 'Languages', required: false, aliases: ['languages spoken'], help: 'e.g. Spanish, English.' },
  { key: 'notes', header: 'Notes', required: false, help: '' },
];

function readContact(values: Values): { item: ContactInput; errors: Errors } {
  const get = (key: string) => (values[key] ?? '').trim();
  const errors: Errors = {};
  const role = readChoice<ContactRole>(get('role'), ROLE_LOOKUP, 'role', 'role', CONTACT_COLUMNS[1].help, errors);
  const country = readCountry(get('country'), errors);
  const item: ContactInput = {
    name: get('name'),
    role: role ?? ('' as ContactRole),
    organisation: get('organisation'),
    country: country ?? ('' as Country),
    phone: get('phone'),
    email: get('email'),
    languages: get('languages'),
    notes: get('notes'),
  };
  mergeValidation(errors, validateContact(item), CONTACT_COLUMNS);
  if (errors.name === undefined && item.name.length > 120) errors.name = 'Name must be 120 characters or fewer';
  return { item, errors };
}

// ─── Documents ────────────────────────────────────────────────────────────────

const DOCUMENT_COLUMNS: readonly ImportColumn[] = [
  { key: 'title', header: 'Title', required: true, aliases: ['name'], help: 'e.g. "Will (England)". Must be unique, so items can name it.' },
  { key: 'type', header: 'Type', required: true, help: `One of: ${DOCUMENT_TYPES.map(humanise).join(', ')}. "Passport" counts as Identity.` },
  { key: 'country', header: 'Country', required: true, help: 'The country that issued it: a 2-letter code or the English name.' },
  { key: 'location', header: 'Where the original is', required: true, aliases: ['location', 'where kept', 'where the original is kept'], help: 'e.g. "Fireproof box, home office".' },
  { key: 'needsApostille', header: 'Needs apostille', required: false, aliases: ['apostille'], help: 'Yes or No. Blank means No.' },
  { key: 'notes', header: 'Notes', required: false, help: '' },
];

const YES = new Set(['yes', 'y', 'true', '1', 'si', 'sí']);
const NO = new Set(['no', 'n', 'false', '0', '']);

function readDocument(values: Values): { item: DocumentInput; errors: Errors } {
  const get = (key: string) => (values[key] ?? '').trim();
  const errors: Errors = {};
  const type = readChoice<DocumentType>(get('type'), DOCUMENT_TYPE_LOOKUP, 'type', 'type', DOCUMENT_COLUMNS[1].help, errors);
  const country = readCountry(get('country'), errors);
  const apostille = get('needsApostille').toLowerCase();
  if (!YES.has(apostille) && !NO.has(apostille)) errors.needsApostille = 'Use Yes or No';
  const item: DocumentInput = {
    title: get('title'),
    type: type ?? ('' as DocumentType),
    country: country ?? ('' as Country),
    location: get('location'),
    needsApostille: YES.has(apostille),
    notes: get('notes'),
  };
  mergeValidation(errors, validateDocument(item), DOCUMENT_COLUMNS);
  if (errors.title === undefined && item.title.length > 120) errors.title = 'Title must be 120 characters or fewer';
  return { item, errors };
}

// ─── Family guide steps ───────────────────────────────────────────────────────

const STEP_COLUMNS: readonly ImportColumn[] = [
  { key: 'title', header: 'Step', required: true, aliases: ['title', 'name'], help: 'A short instruction, e.g. "Call the UK solicitor". Must be unique.' },
  { key: 'detail', header: 'Details', required: false, aliases: ['detail', 'description'], help: 'What to do and what to have ready.' },
  { key: 'order', header: 'Order', required: false, aliases: ['position', 'step number', 'number'], help: 'Whole number: 1 comes first. Blank means after the steps already in HeirFolder, in file order.' },
  { key: 'contact', header: 'Contact', required: false, aliases: ['contacts', 'who to call'], help: 'The name of one contact already in HeirFolder. Import contacts first.' },
];

function readStep(values: Values, vault: ImportVault): { item: GuideStepInput; errors: Errors } {
  const get = (key: string) => (values[key] ?? '').trim();
  const errors: Errors = {};
  const orderRaw = get('order');
  // A blank order is filled in once every row has been read (see numberSteps).
  let order = 1;
  if (orderRaw !== '') {
    order = /^\d+$/.test(orderRaw) ? Number(orderRaw) : NaN;
    if (Number.isNaN(order)) errors.order = 'Use a whole number, e.g. 3';
  }
  let contactId: string | null = null;
  const contactRaw = get('contact');
  if (contactRaw) {
    const names = splitList(contactRaw);
    if (names.length > 1) errors.contact = 'Name one contact per step';
    else {
      const link = linkByName(contactRaw, vault.contacts.map((c) => ({ id: c.id, label: c.name })), 'contact', 'contacts');
      if (link.error) errors.contact = link.error;
      else contactId = link.ids[0] ?? null;
    }
  }
  const item: GuideStepInput = { title: get('title'), detail: get('detail'), order, contactId };
  mergeValidation(errors, validateGuideStep(item), STEP_COLUMNS, { contactId: 'contact' });
  if (errors.title === undefined && item.title.length > 200) errors.title = 'Keep the step to 200 characters or fewer';
  return { item, errors };
}

/** Steps without an order go after everything before them: the steps already in HeirFolder, then earlier rows. */
function numberSteps(rows: { values: Values; item: GuideStepInput }[], vault: ImportVault): void {
  let next = Math.max(0, ...(vault.guideSteps ?? []).map((s) => s.order)) + 1;
  for (const row of rows) {
    if ((row.values.order ?? '').trim() === '') row.item.order = next++;
    else if (Number.isInteger(row.item.order)) next = Math.max(next, row.item.order + 1);
  }
}

// ─── The four kinds ───────────────────────────────────────────────────────────

const SPECS: { [K in ImportKind]: KindSpec<K> } = {
  assets: {
    noun: 'item',
    columns: ASSET_COLUMNS,
    nameColumn: 'name',
    fileName: 'heirfolder-assets-template.csv',
    existingNames: (vault) => vault.assets.map((a) => a.name),
    readRow: readAsset,
    examples: [
      {
        name: '# Example: Everyday checking', category: 'Bank account', country: 'US', currency: 'USD', value: '4,250.00',
        valuedOn: '2026-11-30', institution: 'Example Bank', reference: 'ending 1234',
        howToClaim: 'Call the bank with the death certificate.', lastReviewedOn: '2026-11-30',
      },
      {
        name: '# Example: Family home', category: 'Property', country: 'UK', value: '250,000', ownership: 'Joint',
        ownershipPercent: '50', coOwners: 'Spouse', address: '1 Example Street',
      },
      {
        name: '# Example: Family home mortgage', category: 'Mortgage', country: 'UK', value: '120,000',
        institution: 'Example Building Society', securedAgainst: '# Example: Family home',
      },
    ],
  },
  contacts: {
    noun: 'contact',
    columns: CONTACT_COLUMNS,
    nameColumn: 'name',
    fileName: 'heirfolder-contacts-template.csv',
    existingNames: (vault) => vault.contacts.map((c) => c.name),
    readRow: (values) => readContact(values),
    examples: [
      {
        name: '# Example: Family solicitor', role: 'Lawyer', organisation: 'Example & Co Solicitors', country: 'UK',
        phone: '+44 20 0000 0000', email: 'solicitor@example.com', languages: 'English',
      },
      { name: '# Example: Notary', role: 'Notary', organisation: 'Example Notary Office', country: 'CO', phone: '+57 600 000 0000', languages: 'Spanish' },
    ],
  },
  documents: {
    noun: 'document',
    columns: DOCUMENT_COLUMNS,
    nameColumn: 'title',
    fileName: 'heirfolder-documents-template.csv',
    existingNames: (vault) => vault.documents.map((d) => d.title),
    readRow: (values) => readDocument(values),
    examples: [
      { title: '# Example: Will', type: 'Will', country: 'UK', location: 'Fireproof box, home office', needsApostille: 'Yes' },
      { title: '# Example: Property deed', type: 'Deed', country: 'CO', location: 'Example Notary Office', needsApostille: 'No' },
    ],
  },
  steps: {
    noun: 'step',
    columns: STEP_COLUMNS,
    nameColumn: 'title',
    fileName: 'heirfolder-steps-template.csv',
    existingNames: (vault) => (vault.guideSteps ?? []).map((s) => s.title),
    readRow: (values, _today, vault) => readStep(values, vault),
    examples: [
      { title: '# Example: Get copies of the death certificate', order: '1', detail: 'Ask for at least 10 certified copies. Banks and insurers each keep one.' },
      { title: '# Example: Call the family solicitor', order: '2', detail: 'They hold the will and will explain what happens next. Put the name of a contact already in HeirFolder in the Contact column.' },
    ],
  },
};

export const IMPORT_COLUMNS: { [K in ImportKind]: readonly ImportColumn[] } = {
  assets: ASSET_COLUMNS,
  contacts: CONTACT_COLUMNS,
  documents: DOCUMENT_COLUMNS,
  steps: STEP_COLUMNS,
};

export function templateFileName(kind: ImportKind): string {
  return SPECS[kind].fileName;
}

export function isImportKind(value: string): value is ImportKind {
  return (IMPORT_KINDS as readonly string[]).includes(value);
}

/**
 * The downloadable template: the headings, then example rows. Rows whose name starts with "#" are
 * skipped on import, so the examples can stay in the file. Every example is fictional.
 */
export function buildTemplateCsv(kind: ImportKind): string {
  const { columns, nameColumn, examples } = SPECS[kind];
  const row = (values: Values) => columns.map((c) => values[c.key] ?? '');
  return toCsv([
    columns.map((c) => c.header),
    row({ [nameColumn]: '# Rows starting with # are skipped. Replace these examples with one row per item.' }),
    ...examples.map(row),
  ]);
}

// ─── Preview and commit ───────────────────────────────────────────────────────

/** A link from a debt to what it's secured on: an item already in the vault, or another row of the file. */
export type SecuredAgainst = { existingId: string } | { row: number } | null;

export interface ImportRow<T extends ImportItem = ImportItem> {
  /** The row number, as a spreadsheet shows it (the heading row is row 1). */
  row: number;
  /** The row's values as typed, by column key, for showing in the preview. */
  values: Values;
  /** What will be created, or null if the row has problems. */
  item: T | null;
  /** Assets only. */
  securedAgainst: SecuredAgainst;
  /** Every problem with the row, each naming its column. */
  errors: { column: string; message: string }[];
}

export interface ImportPreview<T extends ImportItem = ImportItem> {
  kind: ImportKind;
  /** Problems with the file as a whole. When there are any, rows is empty. */
  fileErrors: string[];
  /** Headings that aren't columns of this kind. Their values are ignored. */
  ignoredColumns: string[];
  rows: ImportRow<T>[];
  validCount: number;
  errorCount: number;
}

/**
 * Read a CSV file and check every row against the vault as it is now. Nothing is changed.
 */
export function previewImport<K extends ImportKind>(kind: K, csv: string, vault: ImportVault, today: string): ImportPreview<ImportItems[K]> {
  const spec = SPECS[kind] as unknown as KindSpec<ImportKind>;
  const empty = (fileErrors: string[], ignoredColumns: string[] = []): ImportPreview<ImportItems[K]> =>
    ({ kind, fileErrors, ignoredColumns, rows: [], validCount: 0, errorCount: 0 });

  let records: CsvRecord[];
  try {
    records = parseCsv(csv);
  } catch (err) {
    if (err instanceof CsvError) return empty([`The file couldn't be read: ${err.message}.`]);
    throw err;
  }
  const nonBlank = records.filter((r) => r.cells.some((c) => c.trim() !== ''));
  if (nonBlank.length === 0) return empty(['The file is empty. Start from the template.']);

  // Headings
  const headerLookup = new Map<string, ImportColumn>();
  for (const c of spec.columns) for (const h of [c.header, c.key, ...(c.aliases ?? [])]) headerLookup.set(normaliseHeader(h), c);
  const [header, ...dataRecords] = nonBlank;
  const columnIndex = new Map<string, number>();
  const ignoredColumns: string[] = [];
  const fileErrors: string[] = [];
  header.cells.forEach((raw, index) => {
    const heading = raw.trim();
    if (heading === '') return;
    const column = headerLookup.get(normaliseHeader(heading));
    if (!column) ignoredColumns.push(heading);
    else if (columnIndex.has(column.key)) fileErrors.push(`The column "${column.header}" appears more than once.`);
    else columnIndex.set(column.key, index);
  });
  const missing = spec.columns.filter((c) => c.required && !columnIndex.has(c.key)).map((c) => `"${c.header}"`);
  if (missing.length) {
    fileErrors.push(`The file is missing the ${missing.length === 1 ? 'column' : 'columns'} ${missing.join(', ')}. Start from the template, or check the first row holds the headings.`);
  }
  if (fileErrors.length) return empty(fileErrors, ignoredColumns);

  // "#" rows are comments, such as the template's examples.
  const nameIndex = columnIndex.get(spec.nameColumn)!;
  const rowsToRead = dataRecords.filter((r) => !(r.cells[nameIndex] ?? '').trim().startsWith('#'));
  if (rowsToRead.length === 0) return empty(['There are no rows to import. Add one row per item under the headings.'], ignoredColumns);
  if (rowsToRead.length > IMPORT_MAX_ROWS) {
    return empty([`The file has ${rowsToRead.length} rows. Import at most ${IMPORT_MAX_ROWS} at a time.`], ignoredColumns);
  }

  const rows = rowsToRead.map((record) => {
    const values: Values = {};
    for (const [key, index] of columnIndex) values[key] = (record.cells[index] ?? '').trim();
    const { item, errors } = spec.readRow(values, today, vault);
    const extra = record.cells.slice(header.cells.length).some((c) => c.trim() !== '');
    if (extra && !Object.keys(errors).length) {
      errors[spec.nameColumn] = 'This row has more values than there are headings. Check for a stray separator.';
    }
    return { row: record.row, values, item, securedAgainst: null as SecuredAgainst, errors };
  });

  // Names must be unique, in the file and in the vault, so importing the same file twice can't double
  // everything, and so other items can refer to them by name.
  const rowName = (r: (typeof rows)[number]) => r.values[spec.nameColumn] ?? '';
  const taken = new Set(spec.existingNames(vault).map(nameKey));
  const firstRowByName = new Map<string, number>();
  for (const row of rows) {
    const key = nameKey(rowName(row));
    if (!key || row.errors[spec.nameColumn]) continue;
    if (taken.has(key)) {
      row.errors[spec.nameColumn] = `"${rowName(row)}" is already in HeirFolder. Rename this row, or remove it if it's the same ${spec.noun}.`;
    } else if (firstRowByName.has(key)) {
      row.errors[spec.nameColumn] = `Row ${firstRowByName.get(key)} has the same name. Each ${spec.noun} needs its own name.`;
    } else firstRowByName.set(key, row.row);
  }

  if (kind === 'assets') linkSecuredAgainst(rows as unknown as AssetRowDraft[], vault);
  if (kind === 'steps') numberSteps(rows as unknown as { values: Values; item: GuideStepInput }[], vault);

  // A debt secured on another row can only be imported with that row. (Debts can only be secured on
  // assets, which are never secured on anything themselves, so one pass is enough.)
  const rowsWithErrors = new Set(rows.filter((r) => Object.keys(r.errors).length).map((r) => r.row));
  for (const row of rows) {
    const link = row.securedAgainst;
    if (link && 'row' in link && rowsWithErrors.has(link.row) && !Object.keys(row.errors).length) {
      row.errors.securedAgainst = `Row ${link.row}, which this is secured against, needs fixing first. Both rows are imported together.`;
    }
  }

  const result: ImportRow[] = rows.map((row) => {
    const errors = spec.columns.filter((c) => row.errors[c.key]).map((c) => ({ column: c.header, message: row.errors[c.key] }));
    return {
      row: row.row,
      values: row.values,
      item: errors.length ? null : row.item,
      securedAgainst: errors.length ? null : row.securedAgainst,
      errors,
    };
  });
  const errorCount = result.filter((r) => r.errors.length).length;
  return {
    kind,
    fileErrors: [],
    ignoredColumns,
    rows: result as ImportRow<ImportItems[K]>[],
    validCount: result.length - errorCount,
    errorCount,
  };
}

interface AssetRowDraft {
  row: number;
  values: Values;
  item: AssetInput;
  securedAgainst: SecuredAgainst;
  errors: Errors;
}

/** Debts can name what they're secured on: an item already in HeirFolder or another row of this file. */
function linkSecuredAgainst(rows: AssetRowDraft[], vault: ImportVault): void {
  const rowByName = new Map(rows.map((r) => [nameKey(r.item.name), r]));
  for (const row of rows) {
    const target = (row.values.securedAgainst ?? '').trim();
    if (!target) continue;
    if (!row.item.category || !isLiability(row.item.category)) {
      if (row.item.category) row.errors.securedAgainst = 'Only a mortgage, loan or credit card can be secured against something';
      continue;
    }
    if (nameKey(target) === nameKey(row.item.name)) {
      row.errors.securedAgainst = 'An item cannot be secured against itself';
      continue;
    }
    const inFile = rowByName.get(nameKey(target));
    const matches: { category: AssetCategory | ''; link: SecuredAgainst }[] = [
      ...vault.assets.filter((a) => nameKey(a.name) === nameKey(target)).map((a) => ({ category: a.category, link: { existingId: a.id } })),
      ...(inFile ? [{ category: inFile.item.category, link: { row: inFile.row } }] : []),
    ];
    if (matches.length === 0) row.errors.securedAgainst = `There's no item called "${target}" in HeirFolder or in this file`;
    else if (matches.length > 1) row.errors.securedAgainst = `More than one item is called "${target}"`;
    else if (matches[0].category && isLiability(matches[0].category)) {
      row.errors.securedAgainst = `"${target}" is a debt. Name the property or asset it's secured on.`;
    } else row.securedAgainst = matches[0].link;
  }
}

export interface PlanOptions {
  /** Import the rows that are ready and leave out the rest, instead of refusing the whole file. */
  skipInvalid?: boolean;
}

/**
 * Turn a preview into the records to save, with new ids. A debt's link to another row of the file
 * becomes a link to that row's new id. By default the preview must have no problems at all (all or
 * nothing). With `skipInvalid`, only rows without problems are planned, and there must be at least one.
 */
export function planImport<T extends ImportItem>(preview: ImportPreview<T>, newId: () => string, options: PlanOptions = {}): (T & { id: string })[] {
  if (preview.fileErrors.length || preview.validCount === 0 || (!options.skipInvalid && preview.errorCount)) {
    throw new Error(options.skipInvalid ? 'Only a preview with ready rows can be imported' : 'Only a preview with no problems can be imported');
  }
  const ready = preview.rows.filter((r) => r.item !== null);
  const idByRow = new Map(ready.map((r) => [r.row, newId()]));
  return ready.map((row) => {
    const planned = { id: idByRow.get(row.row)!, ...row.item! };
    const link = row.securedAgainst;
    if (link) (planned as unknown as AssetInput).securedAgainstId = 'existingId' in link ? link.existingId : idByRow.get(link.row)!;
    return planned;
  });
}
