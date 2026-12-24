import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { ApiError, createApi } from '../core/api.js';
import type { ProfileRegistry } from '../core/profiles.js';
import type { RateUpdater } from '../core/rate-updater.js';
import type { SyncEngine } from '../core/sync.js';
import type { SharedCopies } from '../core/shared-copies.js';
import type { VaultStore } from '../core/vault-store.js';
import { CALLBACK_PATH, type GoogleAuth } from './google-auth.js';
import { diskFiles, staticPath, type StaticFiles } from './static-files.js';

/**
 * The desktop app's web server: HeirFolder's API (src/core/api.ts) on localhost, plus the web page.
 * This file only deals with HTTP: the session cookie, security headers, reading JSON bodies,
 * refusing requests not addressed to localhost, and serving the page's files.
 */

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
  /** Google Drive sync, and the Google sign-in it uses. Optional. */
  sync?: { engine: SyncEngine; auth: GoogleAuth; shared?: SharedCopies };
  /**
   * Where the browser goes after Google's sign-in, if not to HeirFolder's page. The Mac app signs in
   * outside its own window, and an address of its own (heirfolder://return) brings the person back.
   */
  signInReturn?: string;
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
    throw new ApiError(415, 'Send JSON with Content-Type: application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new ApiError(400, 'Body must be a JSON object');
  }
}

/** Only answer requests addressed to this computer. Blocks DNS-rebinding tricks from web pages. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function isLocalHost(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  return LOCAL_HOSTS.has(host);
}

export function createApp({ profiles, publicDir, today, rateUpdaterFor, sync, signInReturn }: AppOptions): Server {
  const api = createApi({ profiles, today, rateUpdaterFor, sync: sync?.engine, shared: sync?.shared });
  const files = typeof publicDir === 'string' ? diskFiles(publicDir) : publicDir;

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    const relative = staticPath(pathname);
    if (relative === null) throw new ApiError(404, 'Not found');
    const body = await files.read(relative);
    if (body) {
      res.writeHead(200, { 'Content-Type': MIME[extname(relative)] ?? 'application/octet-stream' });
      return void res.end(body);
    }
    // Unknown paths fall back to the app shell so deep links work.
    if (extname(relative)) throw new ApiError(404, 'Not found');
    const shell = await files.read('index.html');
    if (!shell) throw new ApiError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(shell);
  }

  /** Hand the request to the core API, then turn its answer into HTTP: cookie, JSON or a download. */
  async function serveApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const result = await api({
      method: req.method ?? 'GET',
      path,
      session: readCookie(req, COOKIE),
      body: () => readJson(req),
      // The Host header has already been checked: it's localhost or 127.0.0.1.
      origin: `http://${req.headers.host}`,
    });
    if (result.session === null) {
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    } else if (result.session !== undefined) {
      res.setHeader('Set-Cookie', `${COOKIE}=${result.session}; HttpOnly; SameSite=Strict; Path=/`);
    }
    if (result.file) {
      res.writeHead(result.status, {
        'Content-Type': result.file.contentType,
        'Content-Disposition': `attachment; filename="${result.file.fileName}"`,
        'Cache-Control': 'no-store',
      });
      return void res.end(result.file.text);
    }
    sendJson(res, result.status, result.body);
  }

  /**
   * Google's sign-in page sends the browser back here. No session cookie is needed (the page is on
   * 127.0.0.1, the app on localhost): the one-time `state` proves the sign-in was started by the
   * owner from HeirFolder's Settings.
   */
  async function googleCallback(res: ServerResponse, params: URLSearchParams): Promise<void> {
    const result = sync ? await sync.auth.handleCallback(params) : null;
    if (!result) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return void res.end('This Google sign-in link has expired or was not started by HeirFolder. Go back to HeirFolder and choose "Connect Google Drive" again.');
    }
    if (result.ok) await sync!.engine.connected();
    // From Google's file picker: back to the launch screen, to open the vault picked.
    const next = result.picked === undefined
      ? '#/settings'
      : result.ok && result.picked.length
        ? `#/shared?file=${encodeURIComponent(result.picked[0])}`
        : `#/shared?error=${result.ok ? 'none-picked' : 'failed'}`;
    res.writeHead(302, { Location: `${signInReturn ?? result.returnTo}/${next}`, 'Cache-Control': 'no-store' });
    res.end();
  }

  return createServer((req, res) => {
    securityHeaders(res);
    if (!isLocalHost(req)) return sendJson(res, 421, { error: 'HeirFolder only answers on localhost' });
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    const handler = pathname.startsWith('/api/') || pathname === '/api'
      ? serveApi(req, res, pathname)
      : pathname === CALLBACK_PATH && req.method === 'GET'
        ? googleCallback(res, searchParams)
        : serveStatic(res, pathname);
    handler.catch((err: unknown) => {
      if (err instanceof ApiError) {
        sendJson(res, err.status, { error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
      } else {
        console.error(err);
        sendJson(res, 500, { error: 'Something went wrong' });
      }
    });
  });
}
