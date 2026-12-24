import { MAX_FAMILY_PASSPHRASES, WrongPassphraseError } from './crypto.js';
import { FamilyKeyError } from './family-keys.js';
import { buildEmptyVault } from './empty-vault.js';
import { ProfileNotFoundError, ProfileRegistry, ProfileValidationError, TooManyProfilesError } from './profiles.js';
import type { RateUpdater } from './rate-updater.js';
import { SyncError, type SyncEngine } from './sync.js';
import type { SharedCopies } from './shared-copies.js';
import type { VaultStore } from './vault-store.js';
import { buildTemplateCsv, IMPORT_VAULT_KEY, isImportKind, planImport, previewImport, templateFileName } from '../shared/import.js';
import { hasRate, parseRate } from '../shared/money.js';
import { summarise } from '../shared/summary.js';
import {
  validateAsset,
  validateContact,
  validateDocument,
  validateGuideStep,
  type FieldErrors,
} from '../shared/validation.js';
import { NUMBER_STYLES, type NumberStyle, type Role, type VaultData } from '../shared/types.js';
import { isCurrencyCode } from '../shared/world.js';
import { SYNC_CHOICES, type SyncChoice } from '../shared/sync.js';
import { shareMessage, validateShareEmail } from '../shared/family.js';

/**
 * HeirFolder's API, with no web server attached.
 *
 * Every rule lives here: who may do what, validation, and every change to the vault. A request is
 * a plain object (method, path, the caller's session token and a way to read its JSON body), and
 * so is the response. The desktop app puts this behind a localhost HTTP server
 * (src/server/app.ts), which adds cookies, headers and the web page's files. A phone build can
 * call it directly, with no server at all, and get exactly the same behaviour.
 */

export interface ApiRequest {
  method: string;
  /** The URL path, e.g. /api/assets/123 */
  path: string;
  /** The caller's session token, if they have one. */
  session?: string;
  /**
   * Reads the request's JSON body. Only called by routes that take a body, after the access
   * checks, so an unauthorised caller is told so before their body is even looked at.
   * Throws ApiError for a body that isn't a JSON object.
   */
  body: () => Promise<Record<string, unknown>>;
  /** Where the app is being used from, e.g. http://localhost:4310. Google's sign-in page sends the browser back here. */
  origin?: string;
}

export interface ApiResponse {
  status: number;
  /** Sent as JSON. Undefined for 204 No Content. */
  body?: unknown;
  /** A token: the caller now has this session. null: the caller's session has ended. */
  session?: string | null;
  /** A file to download instead of JSON. */
  file?: { contentType: string; fileName: string; text: string };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields?: FieldErrors,
  ) {
    super(message);
  }
}

export interface ApiOptions {
  /** Every profile's vault. Each signed-in session belongs to exactly one profile. */
  profiles: ProfileRegistry;
  /** Returns today's date as YYYY-MM-DD. Injectable so tests can control the clock. */
  today: () => string;
  /**
   * Makes the exchange rate updater for one profile's vault (called once per profile). Optional,
   * so the app also runs without automatic rates.
   */
  rateUpdaterFor?: (store: VaultStore) => RateUpdater;
  /** Makes ids for new records. Defaults to random UUIDs. */
  newId?: () => string;
  /** Vaults shared with this device's Google account (the family side). Optional. */
  shared?: SharedCopies;
  /** Google Drive sync. Optional, so the app also runs without it. */
  sync?: SyncEngine;
}

export type Api = (req: ApiRequest) => Promise<ApiResponse>;

const json = (status: number, body?: unknown): ApiResponse => ({ status, body });

function assertValid(errors: FieldErrors): void {
  if (Object.keys(errors).length > 0) throw new ApiError(422, 'Some fields need attention', errors);
}

/** Keep only known keys so clients can't smuggle extra properties into the vault. */
function pick<T extends object>(body: Record<string, unknown>, template: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(template)) if (key in body) out[key] = body[key];
  return out as Partial<T>;
}

const ASSET_TEMPLATE = {
  name: '', category: '', country: '', institution: '', currency: '', valueMinor: 0, valuedOn: '',
  ownership: '', ownershipPercent: 0, coOwners: '', reference: '', address: '', beneficiaries: '',
  howToClaim: '', contactIds: [], documentIds: [], securedAgainstId: null, notes: '', status: '',
  lastReviewedOn: '',
};
const CONTACT_TEMPLATE = { name: '', role: '', organisation: '', country: '', phone: '', email: '', languages: '', notes: '' };
const DOCUMENT_TEMPLATE = { title: '', type: '', country: '', location: '', needsApostille: false, notes: '' };
const STEP_TEMPLATE = { order: 0, title: '', detail: '', contactId: null };

type Collection = 'assets' | 'contacts' | 'documents' | 'guideSteps';

interface CollectionSpec {
  key: Collection;
  template: object;
  validate: (input: Record<string, unknown>, data: VaultData, id: string | null) => FieldErrors;
  /** Return a message if this item can't be deleted because something depends on it. */
  blockDelete?: (id: string, data: VaultData) => string | null;
}

function referenceErrors(input: Record<string, unknown>, data: VaultData, selfId: string | null): FieldErrors {
  const e: FieldErrors = {};
  const contactIds = new Set(data.contacts.map((c) => c.id));
  const documentIds = new Set(data.documents.map((d) => d.id));
  if (Array.isArray(input.contactIds) && input.contactIds.some((id) => !contactIds.has(id as string))) {
    e.contactIds = 'One or more contacts do not exist';
  }
  if (Array.isArray(input.documentIds) && input.documentIds.some((id) => !documentIds.has(id as string))) {
    e.documentIds = 'One or more documents do not exist';
  }
  const secured = input.securedAgainstId;
  if (typeof secured === 'string') {
    if (secured === selfId) e.securedAgainstId = 'An item cannot be secured against itself';
    else if (!data.assets.some((a) => a.id === secured)) e.securedAgainstId = 'Linked asset does not exist';
  }
  return e;
}

function buildSpecs(today: () => string): Record<string, CollectionSpec> {
  return {
    assets: {
      key: 'assets',
      template: ASSET_TEMPLATE,
      validate: (input, data, id) => ({
        ...validateAsset(input, today()),
        ...referenceErrors(input, data, id),
      }),
      blockDelete: (id, data) => {
        const dependants = data.assets.filter((a) => a.securedAgainstId === id);
        return dependants.length
          ? `Can't delete: ${dependants.map((a) => a.name).join(', ')} is secured against this item`
          : null;
      },
    },
    contacts: {
      key: 'contacts',
      template: CONTACT_TEMPLATE,
      validate: (input) => validateContact(input),
      blockDelete: (id, data) => {
        const users = data.assets.filter((a) => a.contactIds.includes(id)).length +
          data.guideSteps.filter((s) => s.contactId === id).length;
        return users ? `Can't delete: this contact is linked to ${users} item(s)` : null;
      },
    },
    documents: {
      key: 'documents',
      template: DOCUMENT_TEMPLATE,
      validate: (input) => validateDocument(input),
      blockDelete: (id, data) => {
        const users = data.assets.filter((a) => a.documentIds.includes(id)).length;
        return users ? `Can't delete: this document is linked to ${users} item(s)` : null;
      },
    },
    'guide-steps': {
      key: 'guideSteps',
      template: STEP_TEMPLATE,
      validate: (input, data) => {
        const e = validateGuideStep(input);
        if (typeof input.contactId === 'string' && !data.contacts.some((c) => c.id === input.contactId)) {
          e.contactId = 'Contact does not exist';
        }
        return e;
      },
    },
  };
}

interface SignedIn {
  role: Role;
  store: VaultStore;
  profileId: string;
}

export function createApi({ profiles, today, rateUpdaterFor, sync, shared, newId = () => crypto.randomUUID() }: ApiOptions): Api {
  const specs = buildSpecs(today);
  const rateUpdaters = new WeakMap<VaultStore, RateUpdater>();
  const rateUpdaterOf = (store: VaultStore): RateUpdater | undefined => {
    if (!rateUpdaterFor) return undefined;
    let updater = rateUpdaters.get(store);
    if (!updater) rateUpdaters.set(store, (updater = rateUpdaterFor(store)));
    return updater;
  };

  function requireRole(req: ApiRequest, needed?: Role): SignedIn {
    const session = profiles.findSession(req.session);
    if (!session) throw new ApiError(401, 'Please sign in');
    if (needed && session.role !== needed) throw new ApiError(403, 'Only the owner can make changes');
    return session;
  }

  async function sessionBody({ role, store, profileId }: SignedIn) {
    const profile = (await profiles.get(profileId)) ?? { id: profileId, name: store.read().settings.ownerName };
    return { role, ownerName: store.read().settings.ownerName, today: today(), profile };
  }

  async function route(req: ApiRequest): Promise<ApiResponse> {
    const { method, path } = req;
    const segments = path.split('/').filter(Boolean).slice(1); // drop "api"

    if (path === '/api/health' && method === 'GET') return json(200, { ok: true, today: today() });

    if (path === '/api/profiles') {
      // Public on purpose: the launch screen shows a tile per profile before anyone signs in.
      if (method === 'GET') return json(200, await profiles.list());
      if (method === 'POST') {
        const body = await req.body();
        const input = {
          name: typeof body.name === 'string' ? body.name : '',
          ownerPassphrase: typeof body.ownerPassphrase === 'string' ? body.ownerPassphrase : '',
          familyPassphrase: typeof body.familyPassphrase === 'string' ? body.familyPassphrase : '',
        };
        const currency = body.currency === undefined ? 'USD' : body.currency;
        const numberStyle = body.numberStyle === undefined ? 'dot' : body.numberStyle;
        const fields: FieldErrors = {};
        if (!isCurrencyCode(currency)) fields.currency = 'Choose a currency';
        if (!(NUMBER_STYLES as readonly unknown[]).includes(numberStyle)) fields.numberStyle = 'Choose a number style';
        if (Object.keys(fields).length) throw new ApiError(422, 'Some fields need attention', fields);
        try {
          return json(201, await profiles.create(input, buildEmptyVault(input.name.trim(), currency as string, numberStyle as NumberStyle)));
        } catch (err) {
          if (err instanceof ProfileValidationError) throw new ApiError(422, err.message, err.fields);
          if (err instanceof TooManyProfilesError) throw new ApiError(409, err.message);
          throw err;
        }
      }
    }

    // Adding a profile from a vault file made elsewhere. Public, like creating one: it needs a
    // passphrase that opens the file, and adds nothing anyone can open without one.
    if (path === '/api/profiles/import' && method === 'POST') {
      const body = await req.body();
      try {
        return json(201, await profiles.importVault({ name: body.name, passphrase: body.passphrase, vault: body.vault }));
      } catch (err) {
        if (err instanceof ProfileValidationError) throw new ApiError(422, err.message, err.fields);
        if (err instanceof TooManyProfilesError) throw new ApiError(409, err.message);
        throw err;
      }
    }

    // Renaming or deleting a profile: only its owner, signed in to that same profile.
    if (segments[0] === 'profiles' && segments.length === 2 && (method === 'PATCH' || method === 'DELETE')) {
      const id = segments[1];
      const session = requireRole(req, 'owner');
      if (session.profileId !== id) throw new ApiError(403, 'You can only change the profile you have open');
      const body = await req.body();
      try {
        if (method === 'PATCH') return json(200, await profiles.rename(id, body.name));
        await profiles.delete(id, { ownerPassphrase: body.ownerPassphrase, confirmName: body.confirmName });
        await shared?.forget(id);
      } catch (err) {
        if (err instanceof ProfileValidationError) throw new ApiError(422, err.message, err.fields);
        if (err instanceof ProfileNotFoundError) throw new ApiError(404, err.message);
        throw err;
      }
      return { status: 204, session: null };
    }

    if (path === '/api/session') {
      if (method === 'POST') {
        const { passphrase, profileId } = await req.body();
        if (typeof passphrase !== 'string' || passphrase === '') throw new ApiError(400, 'Passphrase is required');
        let id: string;
        if (typeof profileId === 'string' && profileId !== '') id = profileId;
        else {
          // Older clients sent only a passphrase. That still works while there's just one profile.
          const all = await profiles.list();
          if (all.length !== 1) throw new ApiError(400, 'Choose a profile');
          id = all[0].id;
        }
        const store = await profiles.store(id);
        if (!store) throw new ApiError(404, 'That profile does not exist');
        // Open the latest copy: fetch it from Google Drive first if the profile is synced. Waits at most
        // a few seconds and never fails the sign-in.
        await sync?.beforeSignIn(id);
        await shared?.beforeSignIn(id);
        try {
          const { token, role } = await store.signIn(passphrase);
          // One session per browser: signing in to a profile ends any session this browser had before,
          // so a vault isn't left open in memory after switching profiles.
          profiles.signOut(req.session);
          // Refresh exchange rates before the owner's first screen loads. This waits at most the
          // configured timeout and never fails the sign-in: on any problem the saved rates are kept.
          const rateUpdater = rateUpdaterOf(store);
          if (role === 'owner' && rateUpdater) await rateUpdater.update();
          return { status: 200, body: await sessionBody({ role, store, profileId: id }), session: token };
        } catch (err) {
          if (err instanceof WrongPassphraseError) throw new ApiError(401, 'That passphrase is not correct');
          throw err;
        }
      }
      if (method === 'GET') {
        return json(200, await sessionBody(requireRole(req)));
      }
      if (method === 'DELETE') {
        profiles.signOut(req.session);
        return { status: 204, session: null };
      }
    }

    if (path === '/api/vault' && method === 'GET') {
      const { store } = requireRole(req);
      return json(200, store.read());
    }

    if (path === '/api/summary' && method === 'GET') {
      const { store } = requireRole(req);
      return json(200, summarise(store.read(), today()));
    }

    if (path === '/api/rates/status' && method === 'GET') {
      const { store } = requireRole(req, 'owner');
      return json(200, rateUpdaterOf(store)?.status() ?? null);
    }

    if (path === '/api/rates/refresh' && method === 'POST') {
      const { store } = requireRole(req, 'owner');
      const rateUpdater = rateUpdaterOf(store);
      if (!rateUpdater) throw new ApiError(404, 'Automatic exchange rates are not available');
      const status = await rateUpdater.update();
      return json(200, { status, rates: store.read().rates });
    }

    if (path === '/api/rates' && method === 'PUT') {
      const { store } = requireRole(req, 'owner');
      const body = await req.body();
      const errors: FieldErrors = {};
      // Any set of currencies, each with a rate per 1 USD. Whatever is sent replaces the saved set,
      // so a currency you no longer use can be dropped by leaving it out.
      const raw = body.usdTo;
      const usdTo: Record<string, string> = {};
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) errors.usdTo = 'Send rates as an object of currency codes';
      else {
        for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
          if (!isCurrencyCode(code)) {
            errors[code] = `"${code}" isn't a currency code HeirFolder recognises`;
            continue;
          }
          try {
            parseRate(typeof value === 'string' ? value : '');
            usdTo[code] = (value as string).trim();
          } catch (err) {
            errors[code] = (err as Error).message;
          }
        }
        if ((raw as Record<string, unknown>).USD !== '1') errors.USD = 'USD rate must be "1"';
      }
      const asOf = String(body.asOf ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || asOf > today()) errors.asOf = 'Enter a valid date, not in the future';
      assertValid(errors);
      const rates = { asOf, usdTo };
      await store.update((d) => void (d.rates = rates));
      return json(200, rates);
    }

    if (path === '/api/settings' && method === 'PUT') {
      const { store } = requireRole(req, 'owner');
      const body = await req.body();
      const current = store.read().settings;
      const next = { ...current, ...pick(body, { numberStyle: 'dot' as NumberStyle, ...current }) };
      const errors: FieldErrors = {};
      if (typeof next.ownerName !== 'string' || !next.ownerName.trim()) errors.ownerName = 'Name is required';
      if (next.numberStyle !== undefined && !(NUMBER_STYLES as readonly unknown[]).includes(next.numberStyle)) errors.numberStyle = 'Choose a number style';
      if (!isCurrencyCode(next.reportingCurrency)) errors.reportingCurrency = 'Choose a currency';
      else if (next.reportingCurrency !== current.reportingCurrency && !hasRate(store.read().rates, next.reportingCurrency)) {
        errors.reportingCurrency = `Add an exchange rate for ${next.reportingCurrency} first, so totals can be shown in it`;
      }
      if (!Number.isInteger(next.reviewIntervalDays) || next.reviewIntervalDays < 1) {
        errors.reviewIntervalDays = 'Must be a whole number of days';
      }
      if (!Number.isInteger(next.rateMaxAgeDays) || next.rateMaxAgeDays < 1) {
        errors.rateMaxAgeDays = 'Must be a whole number of days';
      }
      assertValid(errors);
      await store.update((d) => void (d.settings = next));
      return json(200, next);
    }

    if (segments[0] === 'family-passphrases' && segments.length <= 3) {
      const { store, profileId } = requireRole(req, 'owner');
      const [, id, sub] = segments;
      const needSync = (): SyncEngine => {
        if (!sync) throw new ApiError(404, 'Google Drive is not available here');
        return sync;
      };
      try {
        if (!id && method === 'GET') return json(200, { passphrases: await store.familyPassphrases(), max: MAX_FAMILY_PASSPHRASES });
        if (!id && method === 'POST') {
          const body = await req.body();
          return json(201, await store.addFamilyPassphrase({ name: body.name, passphrase: body.passphrase }));
        }
        // Whether each share still stands in Drive (null: couldn't check).
        if (id === 'sharing' && !sub && method === 'GET') {
          const shared = (await store.familyPassphrases()).filter((p) => p.sharedWith);
          const live = shared.length && sync ? await sync.sharedWith(profileId) : null;
          const active: Record<string, boolean | null> = {};
          for (const p of shared) {
            const share = await store.familyShare(p.id);
            active[p.id] = live && share ? live.includes(share.permissionId) : null;
          }
          return json(200, { active });
        }
        if (id && sub === 'share' && method === 'POST') {
          const engine = needSync();
          const body = await req.body();
          const emailError = validateShareEmail(body.email);
          if (emailError) throw new ApiError(422, 'Some fields need attention', { email: emailError });
          const email = (body.email as string).trim().toLowerCase();
          const current = (await store.familyPassphrases()).find((p) => p.id === id);
          if (!current) throw new ApiError(404, 'That family passphrase does not exist');
          if (!current.confirmed) throw new ApiError(409, 'Type this family passphrase once to confirm it before sharing');
          const before = await store.familyShare(id);
          const { permissionId } = await engine.share(profileId, email, shareMessage(store.read().settings.ownerName));
          // Shared with a different account before: that one loses access.
          if (before && before.permissionId !== permissionId) await engine.unshare(profileId, before.permissionId);
          return json(200, await store.setFamilyShare(id, { email, permissionId, sharedAt: new Date().toISOString() }));
        }
        if (id && sub === 'share' && method === 'DELETE') {
          const share = await store.familyShare(id);
          if (share) await needSync().unshare(profileId, share.permissionId);
          return json(200, await store.setFamilyShare(id, null));
        }
        if (id && !sub && method === 'PATCH') {
          const body = await req.body();
          return json(200, await store.updateFamilyPassphrase(id, { name: body.name, passphrase: body.passphrase }));
        }
        if (id && !sub && method === 'DELETE') {
          // Stop sharing first, so nobody keeps access to a copy their passphrase can't open.
          const share = (await store.familyPassphrases()).some((p) => p.id === id) ? await store.familyShare(id) : null;
          if (share) await needSync().unshare(profileId, share.permissionId);
          await store.removeFamilyPassphrase(id);
          return { status: 204 };
        }
      } catch (err) {
        if (err instanceof FamilyKeyError) {
          if (err.field) throw new ApiError(422, 'Some fields need attention', { [err.field]: err.message });
          throw new ApiError(err.status, err.message);
        }
        if (err instanceof SyncError) {
          if (err.status === 422) throw new ApiError(422, 'Some fields need attention', { email: err.message });
          throw new ApiError(err.status, err.message);
        }
        throw err;
      }
      throw new ApiError(405, 'Method not allowed');
    }

    // A vault someone shared with this Google account: picked in Google's file picker and opened
    // from the launch screen, so before anyone has signed in. It only ever adds a profile that the
    // passphrase given opens.
    if (path.startsWith('/api/shared')) {
      try {
        if (path === '/api/shared/available' && method === 'GET') return json(200, { canPick: !!shared?.canPick });
        if (!shared) throw new ApiError(404, 'Not found');
        if (path === '/api/shared/pick' && method === 'POST') return json(200, await shared.pick(req.origin));
        if (path === '/api/shared/open' && method === 'POST') {
          const { fileId, name, passphrase } = await req.body();
          if (typeof fileId !== 'string' || !/^[\w-]{1,200}$/.test(fileId)) throw new ApiError(422, 'Pick the vault that was shared with you');
          return json(201, await shared.open(fileId, { name, passphrase }));
        }
        if (path === '/api/shared' && method === 'GET') return json(200, await shared.status(requireRole(req).profileId));
        if (path === '/api/shared/refresh' && method === 'POST') {
          const status = await shared.refresh(requireRole(req).profileId);
          // The owner may have re-locked the vault (removed a family passphrase). That signs everyone
          // out of this copy, and the page has to hear it (401) to stop showing what it has open.
          requireRole(req);
          return json(200, status);
        }
      } catch (err) {
        if (err instanceof SyncError) throw new ApiError(err.status, err.message);
        if (err instanceof ProfileValidationError) throw new ApiError(422, err.message, err.fields);
        if (err instanceof TooManyProfilesError) throw new ApiError(409, err.message);
        throw err;
      }
      throw new ApiError(404, 'Not found');
    }

    // On a phone, the launch screen can connect Google and add a profile from Drive before anyone
    // has signed in. Never on the desktop, whose launch screen anyone at the computer can reach.
    if (sync?.signsInHere && !profiles.findSession(req.session)) {
      try {
        if (path === '/api/sync/drive' && method === 'GET') return json(200, await sync.driveVaults());
        if (path === '/api/sync/connect' && method === 'POST') {
          await sync.connect(undefined);
          return json(200, await sync.driveVaults());
        }
      } catch (err) {
        if (err instanceof SyncError) throw new ApiError(err.status, err.message);
        throw err;
      }
    }
    if (path === '/api/sync/drive/open' && method === 'POST') {
      if (!sync?.signsInHere) throw new ApiError(404, 'Not found');
      const { fileId, name, passphrase } = await req.body();
      if (typeof fileId !== 'string' || !fileId) throw new ApiError(422, 'Choose a vault', { fileId: 'Choose a vault' });
      try {
        return json(201, await sync.openFromDrive(fileId, { name, passphrase }));
      } catch (err) {
        if (err instanceof SyncError) throw new ApiError(err.status, err.message);
        if (err instanceof ProfileValidationError) throw new ApiError(422, err.message, err.fields);
        if (err instanceof TooManyProfilesError) throw new ApiError(409, err.message);
        throw err;
      }
    }

    // Google Drive sync, for the profile that's open. Owner only: the family view is read-only.
    if (path === '/api/sync' || path.startsWith('/api/sync/')) {
      if (!sync) throw new ApiError(404, 'Google Drive sync is not available');
      const { profileId } = requireRole(req, 'owner');
      try {
        return await syncRoute(req, sync, profileId);
      } catch (err) {
        if (err instanceof SyncError) throw new ApiError(err.status, err.message);
        if (err instanceof TooManyProfilesError) throw new ApiError(409, err.message);
        throw err;
      }
    }

    // Spreadsheet import: /api/import/{assets|contacts|documents|steps}[/template|/preview]
    const importMatch = /^\/api\/import\/([a-z]+)(\/template|\/preview)?$/.exec(path);
    if (importMatch && isImportKind(importMatch[1])) {
      const kind = importMatch[1];
      const action = importMatch[2] ?? '';
      if (action === '/template' && method === 'GET') {
        requireRole(req, 'owner');
        // A byte-order mark so Excel reads the file as UTF-8 (names like "Medellín" stay intact).
        return {
          status: 200,
          file: { contentType: 'text/csv; charset=utf-8', fileName: templateFileName(kind), text: `﻿${buildTemplateCsv(kind)}` },
        };
      }
      if (action !== '/template' && method === 'POST') {
        const { store } = requireRole(req, 'owner');
        const { csv, skipInvalid } = await req.body();
        if (typeof csv !== 'string') throw new ApiError(400, 'Send the file\'s text as "csv"');
        if (skipInvalid !== undefined && typeof skipInvalid !== 'boolean') throw new ApiError(400, '"skipInvalid" must be true or false');
        const preview = previewImport(kind, csv, store.read(), today());
        if (action === '/preview') return json(200, preview);
        // Commit: checked again against the vault as it is now. All-or-nothing unless the owner chose
        // to skip the rows with problems.
        if (preview.fileErrors.length || (!skipInvalid && preview.errorCount)) {
          return json(422, { error: 'Nothing was imported. Fix the rows with problems and try again.', preview });
        }
        if (preview.validCount === 0) {
          return json(422, { error: 'Nothing was imported: no row is ready. Fix the rows with problems and try again.', preview });
        }
        const created = planImport(preview, newId, { skipInvalid: skipInvalid === true });
        const key = IMPORT_VAULT_KEY[kind];
        await store.update((d) => void (d[key] as { id: string }[]).push(...created));
        const skipped = preview.rows.filter((r) => r.item === null).map(({ row, values, errors }) => ({ row, values, errors }));
        return json(201, { imported: created.length, ids: created.map((a) => a.id), skipped });
      }
      throw new ApiError(405, 'Method not allowed');
    }

    const spec = specs[segments[0] ?? ''];
    if (spec && segments.length <= 2) {
      const id = segments[1] ?? null;
      const { store } = requireRole(req, method === 'GET' ? undefined : 'owner');
      const list = () => store.read()[spec.key] as { id: string }[];

      if (method === 'GET') {
        if (!id) return json(200, list());
        const item = list().find((x) => x.id === id);
        if (!item) throw new ApiError(404, 'Not found');
        return json(200, item);
      }

      if (method === 'POST' && !id) {
        const input = pick(await req.body(), spec.template) as Record<string, unknown>;
        assertValid(spec.validate(input, store.read(), null));
        const created = { id: newId(), ...input };
        await store.update((d) => void (d[spec.key] as unknown[]).push(created));
        return json(201, created);
      }

      if (method === 'PUT' && id) {
        if (!list().some((x) => x.id === id)) throw new ApiError(404, 'Not found');
        const input = pick(await req.body(), spec.template) as Record<string, unknown>;
        assertValid(spec.validate(input, store.read(), id));
        const updated = { id, ...input };
        await store.update((d) => {
          const items = d[spec.key] as { id: string }[];
          const index = items.findIndex((x) => x.id === id);
          if (index === -1) throw new ApiError(404, 'Not found');
          items[index] = updated;
        });
        return json(200, updated);
      }

      if (method === 'DELETE' && id) {
        if (!list().some((x) => x.id === id)) throw new ApiError(404, 'Not found');
        const blocked = spec.blockDelete?.(id, store.read());
        if (blocked) throw new ApiError(409, blocked);
        await store.update((d) => {
          const items = d[spec.key] as { id: string }[];
          const index = items.findIndex((x) => x.id === id);
          if (index === -1) throw new ApiError(404, 'Not found');
          items.splice(index, 1);
        });
        return { status: 204 };
      }

      throw new ApiError(405, 'Method not allowed');
    }

    throw new ApiError(404, 'Not found');
  }

  async function syncRoute(req: ApiRequest, sync: SyncEngine, profileId: string): Promise<ApiResponse> {
    const { method, path } = req;
    if (path === '/api/sync' && method === 'GET') return json(200, await sync.status(profileId));
    if (path === '/api/sync' && method === 'DELETE') {
      await sync.disconnect();
      return json(200, await sync.status(profileId));
    }
    if (path === '/api/sync/connect' && method === 'POST') {
      const { url } = await sync.connect(req.origin);
      return json(200, url ? { url } : await sync.status(profileId));
    }
    if (path === '/api/sync/profile' && method === 'POST') {
      await sync.enable(profileId);
      return json(200, await sync.status(profileId));
    }
    if (path === '/api/sync/profile' && method === 'DELETE') {
      await sync.disable(profileId);
      return json(200, await sync.status(profileId));
    }
    if (path === '/api/sync/drive' && method === 'GET') {
      if (!sync.signsInHere) throw new ApiError(404, 'Not found');
      return json(200, await sync.driveVaults());
    }
    if (path === '/api/sync/now' && method === 'POST') {
      await sync.sync(profileId);
      return json(200, await sync.status(profileId));
    }
    if (path === '/api/sync/merge' && method === 'GET') return json(200, await sync.mergePreview(profileId));
    if (path === '/api/sync/resolve' && method === 'POST') {
      const { choice, picks } = await req.body();
      if (!SYNC_CHOICES.includes(choice as SyncChoice)) {
        throw new ApiError(422, 'Choose which copy to keep', { choice: 'Choose "device", "drive", "both" or "merge"' });
      }
      const cleanPicks: Record<string, 'device' | 'drive'> = Object.create(null);
      if (picks !== undefined) {
        if (typeof picks !== 'object' || picks === null || Array.isArray(picks)) throw new ApiError(400, '"picks" must be an object');
        for (const [key, side] of Object.entries(picks)) {
          if (side !== 'device' && side !== 'drive') throw new ApiError(422, 'Each pick must be "device" or "drive"', { picks: key });
          cleanPicks[key] = side;
        }
      }
      const { added, linksRemoved } = await sync.resolve(profileId, choice as SyncChoice, cleanPicks);
      // Keeping the Drive copy may have signed everyone out (it was a different vault).
      const signedIn = profiles.findSession(req.session) !== null;
      return {
        status: 200,
        body: { ...(await sync.status(profileId)), ...(added ? { added } : {}), ...(linksRemoved !== undefined ? { linksRemoved } : {}), signedOut: !signedIn },
        ...(signedIn ? {} : { session: null }),
      };
    }
    throw new ApiError(404, 'Not found');
  }

  /** Errors the caller should see become responses. Anything else is a bug and is rethrown. */
  return async (req) => {
    try {
      return await route(req);
    } catch (err) {
      if (err instanceof ApiError) {
        return json(err.status, { error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
      }
      throw err;
    }
  };
}
