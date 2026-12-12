import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { WrongPassphraseError } from './crypto.js';
import { buildEmptyVault } from './empty-vault.js';
import { ProfileNotFoundError, ProfileRegistry, ProfileValidationError, TooManyProfilesError } from './profiles.js';
import type { RateUpdater } from './rate-updater.js';
import { diskFiles, staticPath, type StaticFiles } from './static-files.js';
import type { VaultStore } from './vault-store.js';
import { buildTemplateCsv, IMPORT_VAULT_KEY, isImportKind, planImport, previewImport, templateFileName } from '../shared/import.js';
import { parseRate } from '../shared/money.js';
import { summarise } from '../shared/summary.js';
import {
  validateAsset,
  validateContact,
  validateDocument,
  validateGuideStep,
  type FieldErrors,
} from '../shared/validation.js';
import { CURRENCIES, type Role, type VaultData } from '../shared/types.js';

export interface AppOptions {
  /** Every profile's vault. Each signed-in session belongs to exactly one profile. */
  profiles: ProfileRegistry;
  /** The web page's files: a folder on disk, or files embedded in the .exe. */
  publicDir: string | StaticFiles;
  /** Returns today's date as YYYY-MM-DD. Injectable so tests can control the clock. */
  today: () => string;
  /**
   * Makes the exchange rate updater for one profile's vault (called once per profile). Optional,
   * so the app also runs without automatic rates.
   */
  rateUpdaterFor?: (store: VaultStore) => RateUpdater;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields?: FieldErrors,
  ) {
    super(message);
  }
}

const COOKIE = 'kinfolio_session';
const MAX_BODY_BYTES = 1_000_000;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function securityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON with Content-Type: application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Body must be a JSON object');
  }
}

function assertValid(errors: FieldErrors): void {
  if (Object.keys(errors).length > 0) throw new HttpError(422, 'Some fields need attention', errors);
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

/** Only answer requests addressed to this computer. Blocks DNS-rebinding tricks from web pages. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function isLocalHost(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  return LOCAL_HOSTS.has(host);
}

export function createApp({ profiles, publicDir, today, rateUpdaterFor }: AppOptions): Server {
  const specs = buildSpecs(today);
  const files = typeof publicDir === 'string' ? diskFiles(publicDir) : publicDir;
  const rateUpdaters = new WeakMap<VaultStore, RateUpdater>();
  const rateUpdaterOf = (store: VaultStore): RateUpdater | undefined => {
    if (!rateUpdaterFor) return undefined;
    let updater = rateUpdaters.get(store);
    if (!updater) rateUpdaters.set(store, (updater = rateUpdaterFor(store)));
    return updater;
  };

  async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const relative = staticPath(pathname);
    if (relative === null) throw new HttpError(404, 'Not found');
    const body = await files.read(relative);
    if (body) {
      res.writeHead(200, { 'Content-Type': MIME[extname(relative)] ?? 'application/octet-stream' });
      return void res.end(body);
    }
    // Unknown paths fall back to the app shell so deep links work.
    if (extname(relative)) throw new HttpError(404, 'Not found');
    const shell = await files.read('index.html');
    if (!shell) throw new HttpError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(shell);
  }

  interface SignedIn {
    role: Role;
    store: VaultStore;
    profileId: string;
  }

  function requireRole(req: IncomingMessage, needed?: Role): SignedIn {
    const session = profiles.findSession(readCookie(req, COOKIE));
    if (!session) throw new HttpError(401, 'Please sign in');
    if (needed && session.role !== needed) throw new HttpError(403, 'Only the owner can make changes');
    return session;
  }

  function sessionBody({ role, store, profileId }: SignedIn) {
    const profile = profiles.get(profileId) ?? { id: profileId, name: store.read().settings.ownerName };
    return { role, ownerName: store.read().settings.ownerName, today: today(), profile };
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? 'GET';
    const segments = path.split('/').filter(Boolean).slice(1); // drop "api"

    if (path === '/api/health' && method === 'GET') return sendJson(res, 200, { ok: true, today: today() });

    if (path === '/api/profiles') {
      // Public on purpose: the launch screen shows a tile per profile before anyone signs in.
      if (method === 'GET') return sendJson(res, 200, profiles.list());
      if (method === 'POST') {
        const body = await readJson(req);
        const input = {
          name: typeof body.name === 'string' ? body.name : '',
          ownerPassphrase: typeof body.ownerPassphrase === 'string' ? body.ownerPassphrase : '',
          familyPassphrase: typeof body.familyPassphrase === 'string' ? body.familyPassphrase : '',
        };
        try {
          return sendJson(res, 201, profiles.create(input, buildEmptyVault(input.name.trim())));
        } catch (err) {
          if (err instanceof ProfileValidationError) throw new HttpError(422, err.message, err.fields);
          if (err instanceof TooManyProfilesError) throw new HttpError(409, err.message);
          throw err;
        }
      }
    }

    // Renaming or deleting a profile: only its owner, signed in to that same profile.
    if (segments[0] === 'profiles' && segments.length === 2 && (method === 'PATCH' || method === 'DELETE')) {
      const id = segments[1];
      const session = requireRole(req, 'owner');
      if (session.profileId !== id) throw new HttpError(403, 'You can only change the profile you have open');
      const body = await readJson(req);
      try {
        if (method === 'PATCH') return sendJson(res, 200, profiles.rename(id, body.name));
        profiles.delete(id, { ownerPassphrase: body.ownerPassphrase, confirmName: body.confirmName });
      } catch (err) {
        if (err instanceof ProfileValidationError) throw new HttpError(422, err.message, err.fields);
        if (err instanceof ProfileNotFoundError) throw new HttpError(404, err.message);
        throw err;
      }
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return sendJson(res, 204, undefined);
    }

    if (path === '/api/session') {
      if (method === 'POST') {
        const { passphrase, profileId } = await readJson(req);
        if (typeof passphrase !== 'string' || passphrase === '') throw new HttpError(400, 'Passphrase is required');
        let id: string;
        if (typeof profileId === 'string' && profileId !== '') id = profileId;
        else {
          // Older clients sent only a passphrase. That still works while there's just one profile.
          const all = profiles.list();
          if (all.length !== 1) throw new HttpError(400, 'Choose a profile');
          id = all[0].id;
        }
        const store = profiles.store(id);
        if (!store) throw new HttpError(404, 'That profile does not exist');
        try {
          const { token, role } = store.signIn(passphrase);
          // One session per browser: signing in to a profile ends any session this browser had before,
          // so a vault isn't left open in memory after switching profiles.
          profiles.signOut(readCookie(req, COOKIE));
          // Refresh exchange rates before the owner's first screen loads. This waits at most the
          // configured timeout and never fails the sign-in: on any problem the saved rates are kept.
          const rateUpdater = rateUpdaterOf(store);
          if (role === 'owner' && rateUpdater) await rateUpdater.update();
          res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
          return sendJson(res, 200, sessionBody({ role, store, profileId: id }));
        } catch (err) {
          if (err instanceof WrongPassphraseError) throw new HttpError(401, 'That passphrase is not correct');
          throw err;
        }
      }
      if (method === 'GET') {
        return sendJson(res, 200, sessionBody(requireRole(req)));
      }
      if (method === 'DELETE') {
        profiles.signOut(readCookie(req, COOKIE));
        res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
        return sendJson(res, 204, undefined);
      }
    }

    if (path === '/api/vault' && method === 'GET') {
      const { store } = requireRole(req);
      return sendJson(res, 200, store.read());
    }

    if (path === '/api/summary' && method === 'GET') {
      const { store } = requireRole(req);
      return sendJson(res, 200, summarise(store.read(), today()));
    }

    if (path === '/api/rates/status' && method === 'GET') {
      const { store } = requireRole(req, 'owner');
      return sendJson(res, 200, rateUpdaterOf(store)?.status() ?? null);
    }

    if (path === '/api/rates/refresh' && method === 'POST') {
      const { store } = requireRole(req, 'owner');
      const rateUpdater = rateUpdaterOf(store);
      if (!rateUpdater) throw new HttpError(404, 'Automatic exchange rates are not available');
      const status = await rateUpdater.update();
      return sendJson(res, 200, { status, rates: store.read().rates });
    }

    if (path === '/api/rates' && method === 'PUT') {
      const { store } = requireRole(req, 'owner');
      const body = await readJson(req);
      const errors: FieldErrors = {};
      const usdTo = (body.usdTo ?? {}) as Record<string, unknown>;
      for (const c of CURRENCIES) {
        try {
          parseRate(String(usdTo[c] ?? ''));
        } catch (err) {
          errors[c] = (err as Error).message;
        }
      }
      if (usdTo.USD !== '1') errors.USD = 'USD rate must be "1"';
      const asOf = String(body.asOf ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || asOf > today()) errors.asOf = 'Enter a valid date, not in the future';
      assertValid(errors);
      const rates = { asOf, usdTo: { USD: '1', GBP: String(usdTo.GBP), COP: String(usdTo.COP) } };
      store.update((d) => void (d.rates = rates));
      return sendJson(res, 200, rates);
    }

    if (path === '/api/settings' && method === 'PUT') {
      const { store } = requireRole(req, 'owner');
      const body = await readJson(req);
      const current = store.read().settings;
      const next = { ...current, ...pick(body, current) };
      const errors: FieldErrors = {};
      if (typeof next.ownerName !== 'string' || !next.ownerName.trim()) errors.ownerName = 'Name is required';
      if (!CURRENCIES.includes(next.reportingCurrency)) errors.reportingCurrency = 'Choose a currency';
      if (!Number.isInteger(next.reviewIntervalDays) || next.reviewIntervalDays < 1) {
        errors.reviewIntervalDays = 'Must be a whole number of days';
      }
      if (!Number.isInteger(next.rateMaxAgeDays) || next.rateMaxAgeDays < 1) {
        errors.rateMaxAgeDays = 'Must be a whole number of days';
      }
      assertValid(errors);
      store.update((d) => void (d.settings = next));
      return sendJson(res, 200, next);
    }

    // Spreadsheet import: /api/import/{assets|contacts|documents|steps}[/template|/preview]
    const importMatch = /^\/api\/import\/([a-z]+)(\/template|\/preview)?$/.exec(path);
    if (importMatch && isImportKind(importMatch[1])) {
      const kind = importMatch[1];
      const action = importMatch[2] ?? '';
      if (action === '/template' && method === 'GET') {
        requireRole(req, 'owner');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${templateFileName(kind)}"`,
          'Cache-Control': 'no-store',
        });
        // A byte-order mark so Excel reads the file as UTF-8 (names like "Medellín" stay intact).
        return void res.end(`\uFEFF${buildTemplateCsv(kind)}`);
      }
      if (action !== '/template' && method === 'POST') {
        const { store } = requireRole(req, 'owner');
        const { csv, skipInvalid } = await readJson(req);
        if (typeof csv !== 'string') throw new HttpError(400, 'Send the file\'s text as "csv"');
        if (skipInvalid !== undefined && typeof skipInvalid !== 'boolean') throw new HttpError(400, '"skipInvalid" must be true or false');
        const preview = previewImport(kind, csv, store.read(), today());
        if (action === '/preview') return sendJson(res, 200, preview);
        // Commit: checked again against the vault as it is now. All-or-nothing unless the owner chose
        // to skip the rows with problems.
        if (preview.fileErrors.length || (!skipInvalid && preview.errorCount)) {
          return sendJson(res, 422, { error: 'Nothing was imported. Fix the rows with problems and try again.', preview });
        }
        if (preview.validCount === 0) {
          return sendJson(res, 422, { error: 'Nothing was imported: no row is ready. Fix the rows with problems and try again.', preview });
        }
        const created = planImport(preview, randomUUID, { skipInvalid: skipInvalid === true });
        const key = IMPORT_VAULT_KEY[kind];
        store.update((d) => void (d[key] as { id: string }[]).push(...created));
        const skipped = preview.rows.filter((r) => r.item === null).map(({ row, values, errors }) => ({ row, values, errors }));
        return sendJson(res, 201, { imported: created.length, ids: created.map((a) => a.id), skipped });
      }
      throw new HttpError(405, 'Method not allowed');
    }

    const spec = specs[segments[0] ?? ''];
    if (spec && segments.length <= 2) {
      const id = segments[1] ?? null;
      const { store } = requireRole(req, method === 'GET' ? undefined : 'owner');
      const list = () => store.read()[spec.key] as { id: string }[];

      if (method === 'GET') {
        if (!id) return sendJson(res, 200, list());
        const item = list().find((x) => x.id === id);
        if (!item) throw new HttpError(404, 'Not found');
        return sendJson(res, 200, item);
      }

      if (method === 'POST' && !id) {
        const input = pick(await readJson(req), spec.template) as Record<string, unknown>;
        assertValid(spec.validate(input, store.read(), null));
        const created = { id: randomUUID(), ...input };
        store.update((d) => void (d[spec.key] as unknown[]).push(created));
        return sendJson(res, 201, created);
      }

      if (method === 'PUT' && id) {
        if (!list().some((x) => x.id === id)) throw new HttpError(404, 'Not found');
        const input = pick(await readJson(req), spec.template) as Record<string, unknown>;
        assertValid(spec.validate(input, store.read(), id));
        const updated = { id, ...input };
        store.update((d) => {
          const items = d[spec.key] as { id: string }[];
          items[items.findIndex((x) => x.id === id)] = updated;
        });
        return sendJson(res, 200, updated);
      }

      if (method === 'DELETE' && id) {
        if (!list().some((x) => x.id === id)) throw new HttpError(404, 'Not found');
        const blocked = spec.blockDelete?.(id, store.read());
        if (blocked) throw new HttpError(409, blocked);
        store.update((d) => {
          const items = d[spec.key] as { id: string }[];
          items.splice(items.findIndex((x) => x.id === id), 1);
        });
        return sendJson(res, 204, undefined);
      }

      throw new HttpError(405, 'Method not allowed');
    }

    throw new HttpError(404, 'Not found');
  }

  return createServer((req, res) => {
    securityHeaders(res);
    if (!isLocalHost(req)) return sendJson(res, 421, { error: 'Kinfolio only answers on localhost' });
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    const handler = pathname.startsWith('/api/') || pathname === '/api'
      ? handleApi(req, res, pathname)
      : serveStatic(req, res, pathname);
    handler.catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
      } else {
        console.error(err);
        sendJson(res, 500, { error: 'Something went wrong' });
      }
    });
  });
}
