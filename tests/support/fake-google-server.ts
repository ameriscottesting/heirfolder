import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/**
 * An offline stand-in for Google: the sign-in page, the token endpoint and the small part of the
 * Drive API that HeirFolder uses. No test ever talks to the real Google.
 *
 * It behaves like the real thing where HeirFolder depends on it: PKCE is checked, access tokens
 * expire, a revoked refresh token gets `invalid_grant`, each upload makes a new revision id, and
 * Drive requests without a valid token get 401.
 *
 * Tests steer it through control endpoints under /__google (or the methods on the returned
 * object, for unit tests in the same process):
 *   POST   /__google/reset                   forget every file, token and setting
 *   GET    /__google/files                   every file, with its content
 *   POST   /__google/files {name, content, profileName}  another device uploads a vault into the HeirFolder folder
 *   PUT    /__google/files/:id  {content}    change a file "from another device" (a new revision)
 *   DELETE /__google/files/:id               put a file in the bin
 *   POST   /__google/fail {status, times, match?}  answer the next `times` Drive/token requests
 *                                            (whose path contains `match`) with `status`; status 0 drops the connection
 *   PATCH  /__google/settings {deny?, grantedScope?, delayMs?, pick?}   pick: the file ids the person
 *                                            picks when Google's file picker opens (trigger_onepick)
 *   POST   /__google/forget-history          Drive drops old revisions (only current versions are left)
 *   POST   /__google/expire-access           every access token stops working (HeirFolder must renew)
 *   POST   /__google/revoke-all              every refresh token stops working (sign-in expired)
 *   GET    /__google/stats                   request counts
 *   GET    /__google/invitations             every "shared with you" email Drive would have sent
 *   POST   /__google/authorize {interactive}  what Android's sign-in does on the phone (see
 *                                            src/core/phone-google.ts): an access token, or
 *                                            {code: "consent-required" | "consent-refused"}
 *
 * It answers cross-origin requests (CORS) like Google's APIs do, so the phone build running in a
 * browser page can call it.
 */

export const FAKE_ACCOUNT = 'alex.morgan@example.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  content: string;
  headRevisionId: string;
  modifiedTime: string;
  trashed: boolean;
  revisions: number;
  /** Who else the file is shared with (the owner isn't listed). */
  sharedWith: FakePermission[];
}

export interface FakePermission {
  id: string;
  type: 'user';
  role: 'reader' | 'writer';
  emailAddress: string;
}

/** A "shared with you" email Drive sends when a file is shared. */
export interface FakeInvitation {
  fileId: string;
  to: string;
  message: string;
}

/** Addresses with no Google account behind them: sharing with one fails, as it does on Drive. */
export const NO_GOOGLE_ACCOUNT_DOMAIN = 'no-google.example';

export interface FakeGoogleSettings {
  /** The person clicks "Cancel" on Google's page. */
  deny: boolean;
  /** The permissions the person ticks (Google lets them untick Drive). */
  grantedScope: string;
  /** Wait this long before answering Drive requests. */
  delayMs: number;
  /** What the person picks in Google's file picker (file ids). Empty: they close it without picking. */
  pick: string[];
}

interface Failure {
  status: number;
  times: number;
  match: string;
}

export interface FakeGoogleStats {
  uploads: number;
  downloads: number;
  tokenRefreshes: number;
  driveRequests: number;
}

export interface FakeGoogle {
  /** e.g. http://127.0.0.1:4395, to use as KINFOLIO_GOOGLE_BASE_URL */
  url: string;
  files: () => FakeFile[];
  /** Another device uploads a vault into the HeirFolder folder (or the old Kinfolio one; made if needed). */
  addVault: (fileName: string, content: string, profileName: string) => FakeFile;
  /** An empty folder in My Drive, e.g. the "Kinfolio" folder an older version made. */
  addFolder: (name: string) => FakeFile;
  /** Another device saves this file: new content, new revision. */
  editRemote: (id: string, content: string) => FakeFile;
  trash: (id: string) => void;
  /** Drive drops every old revision (keeps only each file's current one). */
  forgetHistory: () => void;
  fail: (status: number, times?: number, match?: string) => void;
  set: (settings: Partial<FakeGoogleSettings>) => void;
  expireAccessTokens: () => void;
  revokeAll: () => void;
  /** A valid access token, for tests that drive the Drive client directly. */
  issueAccessToken: () => string;
  stats: () => FakeGoogleStats;
  /** Every "shared with you" email sent, oldest first. */
  invitations: () => FakeInvitation[];
  reset: () => void;
  close: () => Promise<void>;
}

const DEFAULT_SETTINGS: FakeGoogleSettings = { deny: false, grantedScope: DRIVE_SCOPE, delayMs: 0, pick: [] };

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function send(res: ServerResponse, status: number, body?: unknown, contentType = 'application/json'): void {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
}

const driveError = (res: ServerResponse, status: number, message: string) =>
  send(res, status, { error: { code: status, message } });

/** Drive's metadata view of a file: only the fields asked for, like the real API. */
function view(file: FakeFile, fields: string | null): Record<string, unknown> {
  const all: Record<string, unknown> = {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    headRevisionId: file.mimeType === FOLDER_MIME ? undefined : file.headRevisionId,
    modifiedTime: file.modifiedTime,
    trashed: file.trashed,
    appProperties: file.appProperties,
    parents: file.parents,
  };
  if (!fields) return { id: file.id, name: file.name, mimeType: file.mimeType };
  const wanted = fields.replace(/^files\((.*)\)$/, '$1').split(',').map((f) => f.trim());
  return Object.fromEntries(wanted.filter((f) => all[f] !== undefined).map((f) => [f, all[f]]));
}

/** The few Drive search queries HeirFolder sends. Anything else is refused, so a change is noticed. */
function matcher(q: string): ((f: FakeFile) => boolean) | null {
  const byName = /^name='([^']+)' and mimeType='([^']+)' and trashed=false$/.exec(q);
  if (byName) return (f) => f.name === byName[1] && f.mimeType === byName[2] && !f.trashed;
  const inFolder = /^'([^']+)' in parents and trashed=false$/.exec(q);
  if (inFolder) return (f) => f.parents.includes(inFolder[1]) && !f.trashed;
  return null;
}

function parseMultipart(body: string, contentType: string): { metadata: Record<string, unknown>; content: string } | null {
  const boundary = /boundary=([^;]+)/.exec(contentType)?.[1];
  if (!boundary) return null;
  const parts = body.split(`--${boundary}`).slice(1, -1);
  if (parts.length !== 2) return null;
  const partBody = (part: string) => part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '');
  try {
    return { metadata: JSON.parse(partBody(parts[0])) as Record<string, unknown>, content: partBody(parts[1]) };
  } catch {
    return null;
  }
}

export async function startFakeGoogle(port = 0): Promise<FakeGoogle> {
  let files = new Map<string, FakeFile>();
  const codes = new Map<string, { challenge: string; redirectUri: string; clientId: string }>();
  let accessTokens = new Set<string>();
  let refreshTokens = new Set<string>();
  let failures: Failure[] = [];
  let settings: FakeGoogleSettings = { ...DEFAULT_SETTINGS };
  let stats: FakeGoogleStats = { uploads: 0, downloads: 0, tokenRefreshes: 0, driveRequests: 0 };
  /** Phone sign-in: whether the person has allowed HeirFolder (Android remembers this). */
  let granted = false;
  let clock = Date.parse('2026-12-01T09:00:00Z');
  const sockets = new Set<Socket>();
  /** Every revision's content, by file and revision id, like Drive's revision history. */
  let history = new Map<string, string>();
  let invitations: FakeInvitation[] = [];

  const tick = () => new Date((clock += 1000)).toISOString();
  const newRevision = (file: FakeFile) => {
    file.revisions++;
    file.headRevisionId = `rev-${file.id.slice(0, 6)}-${file.revisions}`;
    file.modifiedTime = tick();
    history.set(`${file.id}/${file.headRevisionId}`, file.content);
  };
  const issueAccessToken = () => {
    const token = `ya29.fake-${randomUUID()}`;
    accessTokens.add(token);
    return token;
  };

  function takeFailure(path: string): Failure | null {
    const failure = failures.find((f) => path.includes(f.match));
    if (!failure) return null;
    if (--failure.times <= 0) failures = failures.filter((f) => f !== failure);
    return failure;
  }

  async function handleControl(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname.slice('/__google'.length);
    const body = req.method === 'GET' || req.method === 'DELETE' ? {} : (JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>);
    if (path === '/reset' && req.method === 'POST') return void (fake.reset(), send(res, 204));
    if (path === '/files' && req.method === 'GET') return send(res, 200, fake.files());
    const fileMatch = /^\/files\/([^/]+)$/.exec(path);
    if (path === '/files' && req.method === 'POST') {
      return send(res, 201, fake.addVault(String(body.name), String(body.content), String(body.profileName)));
    }
    if (fileMatch && req.method === 'PUT') {
      if (!files.has(fileMatch[1])) return send(res, 404, { error: 'no such file' });
      return send(res, 200, fake.editRemote(fileMatch[1], String(body.content)));
    }
    if (fileMatch && req.method === 'DELETE') return void (fake.trash(fileMatch[1]), send(res, 204));
    if (path === '/fail' && req.method === 'POST') {
      fake.fail(Number(body.status), body.times === undefined ? 1 : Number(body.times), typeof body.match === 'string' ? body.match : '');
      return send(res, 204);
    }
    if (path === '/settings' && req.method === 'PATCH') return void (fake.set(body as Partial<FakeGoogleSettings>), send(res, 204));
    if (path === '/forget-history' && req.method === 'POST') return void (fake.forgetHistory(), send(res, 204));
    if (path === '/expire-access' && req.method === 'POST') return void (fake.expireAccessTokens(), send(res, 204));
    if (path === '/revoke-all' && req.method === 'POST') return void (fake.revokeAll(), send(res, 204));
    if (path === '/stats' && req.method === 'GET') return send(res, 200, stats);
    if (path === '/invitations' && req.method === 'GET') return send(res, 200, invitations);
    if (path === '/health') return send(res, 200, { ok: true });
    if (path === '/authorize' && req.method === 'POST') {
      if (!granted && !body.interactive) return send(res, 401, { code: 'consent-required', message: 'Connect Google Drive again.' });
      if (!granted && settings.deny) return send(res, 403, { code: 'consent-refused', message: 'Google Drive was not connected: access was not allowed.' });
      if (settings.grantedScope !== DRIVE_SCOPE) {
        return send(res, 403, { code: 'scope-missing', message: 'Google Drive was not connected: tick the box that lets HeirFolder see the files it creates.' });
      }
      granted = true;
      if (typeof body.clearToken === 'string') accessTokens.delete(body.clearToken);
      if (body.pick) return send(res, 200, { accessToken: issueAccessToken(), pickedFileIds: [...settings.pick] });
      return send(res, 200, { accessToken: issueAccessToken() });
    }
    send(res, 404, { error: 'unknown control endpoint' });
  }

  async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const pending = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      if (!pending) return send(res, 400, { error: 'invalid_grant', error_description: 'Bad or used code' });
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== pending.challenge) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE check failed' });
      if (form.get('redirect_uri') !== pending.redirectUri || form.get('client_id') !== pending.clientId) {
        return send(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri or client_id mismatch' });
      }
      const refresh = `1//fake-${randomUUID()}`;
      refreshTokens.add(refresh);
      return send(res, 200, { access_token: issueAccessToken(), expires_in: 3599, refresh_token: refresh, scope: settings.grantedScope, token_type: 'Bearer' });
    }
    if (grant === 'refresh_token') {
      stats.tokenRefreshes++;
      if (!refreshTokens.has(form.get('refresh_token') ?? '')) {
        return send(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      }
      return send(res, 200, { access_token: issueAccessToken(), expires_in: 3599, scope: settings.grantedScope, token_type: 'Bearer' });
    }
    send(res, 400, { error: 'unsupported_grant_type' });
  }

  async function handleDrive(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    stats.driveRequests++;
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!accessTokens.has(token)) return driveError(res, 401, 'Request had invalid authentication credentials.');
    const fields = url.searchParams.get('fields');
    const path = url.pathname;

    if (path === '/drive/v3/about' && req.method === 'GET') return send(res, 200, { user: { emailAddress: FAKE_ACCOUNT } });

    if (path === '/drive/v3/files' && req.method === 'GET') {
      const match = matcher(url.searchParams.get('q') ?? '');
      if (!match) return driveError(res, 400, `Fake Drive doesn't understand q=${url.searchParams.get('q')}`);
      return send(res, 200, { files: [...files.values()].filter(match).map((f) => view(f, fields)) });
    }

    if (path === '/drive/v3/files' && req.method === 'POST') {
      const metadata = JSON.parse(await readBody(req)) as { name: string; mimeType: string; parents?: string[] };
      const file: FakeFile = {
        id: `fake${randomUUID().replace(/-/g, '').slice(0, 20)}`, name: metadata.name, mimeType: metadata.mimeType,
        parents: metadata.parents ?? ['root'], appProperties: {}, content: '', headRevisionId: '', modifiedTime: '', trashed: false, revisions: 0,
        sharedWith: [],
      };
      newRevision(file);
      files.set(file.id, file);
      return send(res, 200, view(file, fields));
    }

    const revisionMatch = /^\/drive\/v3\/files\/([^/]+)\/revisions\/([^/]+)$/.exec(path);
    if (revisionMatch && req.method === 'GET' && url.searchParams.get('alt') === 'media') {
      const content = history.get(`${revisionMatch[1]}/${revisionMatch[2]}`);
      if (content === undefined) return driveError(res, 404, 'Revision not found');
      stats.downloads++;
      return send(res, 200, content, 'application/json');
    }

    const permissionsMatch = /^\/drive\/v3\/files\/([^/]+)\/permissions(?:\/([^/]+))?$/.exec(path);
    if (permissionsMatch) {
      const file = files.get(permissionsMatch[1]);
      if (!file || file.trashed) return driveError(res, 404, `File not found: ${permissionsMatch[1]}.`);
      const permissionId = permissionsMatch[2];
      if (!permissionId && req.method === 'GET') {
        return send(res, 200, { permissions: [{ id: 'owner-permission', type: 'user', role: 'owner', emailAddress: FAKE_ACCOUNT }, ...file.sharedWith] });
      }
      if (!permissionId && req.method === 'POST') {
        const body = JSON.parse(await readBody(req)) as { type?: string; role?: string; emailAddress?: string };
        const email = String(body.emailAddress ?? '').toLowerCase();
        if (body.type !== 'user' || (body.role !== 'reader' && body.role !== 'writer') || !email.includes('@')) {
          return driveError(res, 400, 'Invalid permission');
        }
        if (email.endsWith(`@${NO_GOOGLE_ACCOUNT_DOMAIN}`)) {
          return driveError(res, 400, `Bad Request. User message: "You are trying to invite ${email}. Since there is no Google account associated with this email address, you must check the 'Notify people' box to invite this recipient."`);
        }
        // Drive gives each person the same permission id on every file.
        const permission: FakePermission = { id: `perm-${createHash('sha256').update(email).digest('hex').slice(0, 12)}`, type: 'user', role: body.role, emailAddress: email };
        file.sharedWith = [...file.sharedWith.filter((p) => p.id !== permission.id), permission];
        if (url.searchParams.get('sendNotificationEmail') !== 'false') {
          invitations.push({ fileId: file.id, to: email, message: url.searchParams.get('emailMessage') ?? '' });
        }
        return send(res, 200, permission);
      }
      if (permissionId && req.method === 'DELETE') {
        if (!file.sharedWith.some((p) => p.id === permissionId)) return driveError(res, 404, `Permission not found: ${permissionId}.`);
        file.sharedWith = file.sharedWith.filter((p) => p.id !== permissionId);
        res.writeHead(204).end();
        return;
      }
    }

    const fileMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (fileMatch && req.method === 'PATCH') {
      // Metadata only: HeirFolder renames its old Kinfolio folder this way.
      const file = files.get(fileMatch[1]);
      if (!file || file.trashed) return driveError(res, 404, `File not found: ${fileMatch[1]}.`);
      const body = JSON.parse(await readBody(req)) as { name?: string };
      if (typeof body.name === 'string') file.name = body.name;
      return send(res, 200, view(file, fields));
    }
    if (fileMatch && req.method === 'GET') {
      const file = files.get(fileMatch[1]);
      if (!file) return driveError(res, 404, `File not found: ${fileMatch[1]}.`);
      if (url.searchParams.get('alt') === 'media') {
        stats.downloads++;
        return send(res, 200, file.content, 'application/json');
      }
      return send(res, 200, view(file, fields));
    }

    if (path === '/upload/drive/v3/files' && req.method === 'POST' && url.searchParams.get('uploadType') === 'multipart') {
      const parsed = parseMultipart(await readBody(req), req.headers['content-type'] ?? '');
      if (!parsed) return driveError(res, 400, 'Malformed multipart body');
      const { metadata, content } = parsed;
      const file: FakeFile = {
        id: `fake${randomUUID().replace(/-/g, '').slice(0, 20)}`,
        name: String(metadata.name),
        mimeType: String(metadata.mimeType ?? 'application/octet-stream'),
        parents: (metadata.parents as string[]) ?? ['root'],
        appProperties: (metadata.appProperties as Record<string, string>) ?? {},
        content, headRevisionId: '', modifiedTime: '', trashed: false, revisions: 0, sharedWith: [],
      };
      if (!file.parents.every((p) => p === 'root' || files.get(p)?.mimeType === FOLDER_MIME)) return driveError(res, 404, 'Parent folder not found');
      newRevision(file);
      files.set(file.id, file);
      stats.uploads++;
      return send(res, 200, view(file, fields));
    }

    const uploadMatch = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (uploadMatch && req.method === 'PATCH' && url.searchParams.get('uploadType') === 'media') {
      const file = files.get(uploadMatch[1]);
      if (!file) return driveError(res, 404, `File not found: ${uploadMatch[1]}.`);
      file.content = await readBody(req);
      newRevision(file);
      stats.uploads++;
      return send(res, 200, view(file, fields));
    }

    driveError(res, 404, `Fake Drive has no ${req.method} ${path}`);
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake-google');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600',
      });
      return void res.end();
    }
    try {
      if (url.pathname.startsWith('/__google')) return await handleControl(req, res, url);

      if (url.pathname === '/o/oauth2/v2/auth' && req.method === 'GET') {
        // Google's consent page, already clicked through.
        const p = url.searchParams;
        const back = new URL(p.get('redirect_uri') ?? '');
        back.searchParams.set('state', p.get('state') ?? '');
        if (settings.deny) back.searchParams.set('error', 'access_denied');
        else {
          if (p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return send(res, 400, 'PKCE required', 'text/plain');
          if (p.get('scope') !== DRIVE_SCOPE) return send(res, 400, `Unexpected scope ${p.get('scope')}`, 'text/plain');
          const code = `4/fake-${randomUUID()}`;
          codes.set(code, { challenge: p.get('code_challenge')!, redirectUri: p.get('redirect_uri')!, clientId: p.get('client_id')! });
          back.searchParams.set('code', code);
          back.searchParams.set('scope', settings.grantedScope);
          if (p.get('trigger_onepick') === 'true') {
            if (p.get('prompt') !== 'consent') return send(res, 400, 'The file picker needs prompt=consent', 'text/plain');
            if (settings.pick.length) back.searchParams.set('picked_file_ids', settings.pick.join(','));
          }
        }
        res.writeHead(302, { Location: back.toString() });
        return void res.end();
      }

      const failure = takeFailure(url.pathname);
      if (failure) {
        if (failure.status === 0) return void req.socket.destroy();
        return driveError(res, failure.status, `Injected failure ${failure.status}`);
      }
      if (settings.delayMs) await new Promise((r) => setTimeout(r, settings.delayMs));

      if (url.pathname === '/token' && req.method === 'POST') return await handleToken(req, res);
      if (url.pathname === '/revoke' && req.method === 'POST') {
        const token = new URLSearchParams(await readBody(req)).get('token') ?? '';
        refreshTokens.delete(token);
        // Revoking an access token takes back the whole permission, as Google does.
        if (accessTokens.has(token)) {
          accessTokens = new Set();
          granted = false;
        }
        return send(res, 200, {});
      }
      if (url.pathname.startsWith('/drive/') || url.pathname.startsWith('/upload/')) return await handleDrive(req, res, url);
      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 500, { error: { code: 500, message: String(err) } });
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const fake: FakeGoogle = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    files: () => [...files.values()].map((f) => ({ ...f, sharedWith: f.sharedWith.map((p) => ({ ...p })) })),
    addFolder: (name) => {
      const folder: FakeFile = {
        id: `fake${randomUUID().replace(/-/g, '').slice(0, 20)}`, name, mimeType: FOLDER_MIME, parents: ['root'],
        appProperties: {}, content: '', headRevisionId: '', modifiedTime: '', trashed: false, revisions: 0, sharedWith: [],
      };
      newRevision(folder);
      files.set(folder.id, folder);
      return { ...folder };
    },
    addVault: (fileName, content, profileName) => {
      const blank = { appProperties: {}, content: '', headRevisionId: '', modifiedTime: '', trashed: false, revisions: 0, sharedWith: [] };
      let folder = [...files.values()].find((f) => (f.name === 'HeirFolder' || f.name === 'Kinfolio') && f.mimeType === FOLDER_MIME && !f.trashed);
      if (!folder) {
        folder = { ...blank, id: `fake${randomUUID().replace(/-/g, '').slice(0, 20)}`, name: 'HeirFolder', mimeType: FOLDER_MIME, parents: ['root'] };
        newRevision(folder);
        files.set(folder.id, folder);
      }
      const file: FakeFile = {
        ...blank, id: `fake${randomUUID().replace(/-/g, '').slice(0, 20)}`, name: fileName, mimeType: 'application/json',
        parents: [folder.id], appProperties: { kinfolioProfile: profileName }, content,
      };
      newRevision(file);
      files.set(file.id, file);
      return { ...file };
    },
    editRemote: (id, content) => {
      const file = files.get(id);
      if (!file) throw new Error(`No fake file ${id}`);
      file.content = content;
      newRevision(file);
      return { ...file };
    },
    trash: (id) => {
      const file = files.get(id);
      if (file) {
        file.trashed = true;
        file.modifiedTime = tick();
      }
    },
    forgetHistory: () => void (history = new Map([...history].filter(([key]) => [...files.values()].some((f) => key === `${f.id}/${f.headRevisionId}`)))),
    fail: (status, times = 1, match = '') => void failures.push({ status, times, match }),
    set: (s) => void (settings = { ...settings, ...s }),
    expireAccessTokens: () => void (accessTokens = new Set()),
    revokeAll: () => {
      refreshTokens = new Set();
      granted = false;
    },
    issueAccessToken,
    stats: () => ({ ...stats }),
    invitations: () => invitations.map((i) => ({ ...i })),
    reset: () => {
      files = new Map();
      invitations = [];
      history = new Map();
      codes.clear();
      accessTokens = new Set();
      refreshTokens = new Set();
      granted = false;
      failures = [];
      settings = { ...DEFAULT_SETTINGS };
      stats = { uploads: 0, downloads: 0, tokenRefreshes: 0, driveRequests: 0 };
    },
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
  return fake;
}
