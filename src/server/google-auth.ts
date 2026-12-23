import { createHash, randomBytes } from 'node:crypto';
import { DRIVE_SCOPE, DriveError } from '../core/drive.js';
import type { Storage } from '../core/storage.js';
import { SyncError, type DriveAccount } from '../core/sync.js';

/**
 * Signing in to Google from the desktop app, the way Google recommends for desktop apps: the
 * browser opens Google's sign-in page, Google sends it back to HeirFolder's own address on this
 * computer (http://127.0.0.1:<port>/oauth/google/callback) with a one-time code, and HeirFolder swaps
 * the code for tokens. PKCE (a secret made fresh for every sign-in) and a random `state` make sure
 * the code is only any use to the HeirFolder that asked for it.
 *
 * HeirFolder asks for one permission, `drive.file`: it can only see files it made itself.
 *
 * The long-lived "refresh token" is saved in the data folder as google-token.json (readable by
 * your Windows account only, and never committed: see .gitignore and npm run check:vaults). Short
 * access tokens are kept in memory. Disconnecting revokes the token with Google and deletes the file.
 *
 * Which Google project to sign in with comes from Google's own download for a "Desktop app"
 * client, saved as google-client.json in the data folder (see docs/GOOGLE-SETUP.md), or from the
 * KINFOLIO_GOOGLE_CLIENT_ID and KINFOLIO_GOOGLE_CLIENT_SECRET settings. The released Windows app has
 * HeirFolder's own client built in, so people who install it have nothing to set up. For a desktop app Google
 * doesn't treat the "client secret" as secret, but it's kept out of Git all the same.
 */

export const TOKEN_FILE = 'google-token.json';
export const CLIENT_FILE = 'google-client.json';
export const CALLBACK_PATH = '/oauth/google/callback';

export interface GoogleClient {
  clientId: string;
  clientSecret?: string;
}

export interface GoogleEndpoints {
  auth: string;
  token: string;
  revoke: string;
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
};

/**
 * Reads the client from Google's download ({"installed": {...}}), or the same fields at the top
 * level. Returns a message for a file that isn't right.
 */
export function parseGoogleClient(text: string): GoogleClient | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return `${CLIENT_FILE} isn't valid JSON`;
  }
  const root = (parsed ?? {}) as Record<string, unknown>;
  if (root.web) return `${CLIENT_FILE} is for a "Web application" client. Create a "Desktop app" client instead.`;
  const fields = (root.installed ?? root) as Record<string, unknown>;
  if (typeof fields.client_id !== 'string' || !fields.client_id.endsWith('.apps.googleusercontent.com')) {
    return `${CLIENT_FILE} has no client_id. Download the JSON for a "Desktop app" client from the Google Cloud console.`;
  }
  return {
    clientId: fields.client_id,
    clientSecret: typeof fields.client_secret === 'string' ? fields.client_secret : undefined,
  };
}

/**
 * The client from the environment, or the data folder, or else the one built in to the app. A broken
 * client file is a startup error.
 */
export async function loadGoogleClient(storage: Storage, env: NodeJS.ProcessEnv, builtIn: GoogleClient | null = null): Promise<GoogleClient | null> {
  if (env.KINFOLIO_GOOGLE_CLIENT_ID) {
    return { clientId: env.KINFOLIO_GOOGLE_CLIENT_ID, clientSecret: env.KINFOLIO_GOOGLE_CLIENT_SECRET || undefined };
  }
  const text = await storage.read(CLIENT_FILE);
  if (text === null) return builtIn;
  const client = parseGoogleClient(text);
  if (typeof client === 'string') throw new Error(client);
  return client;
}

const base64Url = (bytes: Buffer) => bytes.toString('base64url');

interface PendingSignIn {
  verifier: string;
  redirectUri: string;
  returnTo: string;
  expires: number;
  /** Google's file picker, to choose a vault someone shared. */
  pick?: boolean;
  /** Already connected as this account: the pick must be made with the same one. */
  account?: string | null;
}

interface SavedToken {
  refresh_token: string;
  scope?: string;
  savedAt: string;
}

export interface GoogleAuthOptions {
  storage: Storage;
  client: GoogleClient | null;
  endpoints?: GoogleEndpoints;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** The email of the account an access token belongs to (to check a pick used the connected account). */
  accountOf?: (accessToken: string) => Promise<string | null>;
  /** The email of the account HeirFolder is connected to now, if known. */
  connectedAccount?: () => Promise<string | null>;
}

/** What came back from Google's page. */
export interface CallbackResult {
  returnTo: string;
  ok: boolean;
  /** Set when this was Google's file picker: the files picked (none if the person picked nothing). */
  picked?: string[];
}

export class GoogleAuth implements DriveAccount {
  private readonly storage: Storage;
  private readonly client: GoogleClient | null;
  private readonly endpoints: GoogleEndpoints;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingSignIn>();
  private access: { token: string; expires: number } | null = null;
  private error: string | null = null;
  private readonly accountOf?: (accessToken: string) => Promise<string | null>;
  private readonly connectedAccount?: () => Promise<string | null>;

  constructor(options: GoogleAuthOptions) {
    this.accountOf = options.accountOf;
    this.connectedAccount = options.connectedAccount;
    this.storage = options.storage;
    this.client = options.client;
    this.endpoints = options.endpoints ?? GOOGLE_ENDPOINTS;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
  }

  get configured(): boolean {
    return this.client !== null;
  }

  lastError(): string | null {
    return this.error;
  }

  async connected(): Promise<boolean> {
    return this.client !== null && (await this.storage.exists(TOKEN_FILE));
  }

  /**
   * Google's sign-in page for this computer. `returnTo` is the address HeirFolder was opened at
   * (http://localhost:4310); the browser comes back there once sign-in is done.
   */
  connectUrl(returnTo: string): Promise<string> {
    return this.authUrl(returnTo, false);
  }

  /**
   * Google's file picker, which also signs in: to choose the vault someone shared with this Google
   * account. If HeirFolder is already connected, the same account must be used.
   */
  pickUrl(returnTo: string): Promise<string> {
    return this.authUrl(returnTo, true);
  }

  private async authUrl(returnTo: string, pick: boolean): Promise<string> {
    if (!this.client) {
      throw new SyncError(409, `Google sign-in isn't set up on this computer yet. Save your Google client file as ${CLIENT_FILE} in HeirFolder's data folder (see docs/GOOGLE-SETUP.md), then restart HeirFolder.`);
    }
    const origin = new URL(returnTo);
    // Google's advice for desktop apps: the loopback IP address, not "localhost".
    const redirectUri = `http://127.0.0.1:${origin.port || '80'}${CALLBACK_PATH}`;
    const verifier = base64Url(randomBytes(32));
    const state = base64Url(randomBytes(24));
    for (const [key, p] of this.pending) if (p.expires < this.now()) this.pending.delete(key);
    const account = pick && (await this.connected()) ? (await this.connectedAccount?.()) ?? null : null;
    this.pending.set(state, { verifier, redirectUri, returnTo: origin.origin, expires: this.now() + 10 * 60_000, pick, account });
    const url = new URL(this.endpoints.auth);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPE,
      state,
      code_challenge: base64Url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      // A refresh token, so HeirFolder stays connected.
      access_type: 'offline',
      prompt: 'consent',
      // Google's file picker (desktop and mobile apps): the person picks the shared vault.
      ...(pick ? { trigger_onepick: 'true', mimetypes: 'application/json' } : {}),
      ...(account ? { login_hint: account } : {}),
    }).toString();
    return url.toString();
  }

  /**
   * Google sent the browser back. Swap the code for tokens and save the refresh token. Returns where
   * to send the browser next, and whether it worked. An unknown or old `state` returns null: that
   * request didn't come from a sign-in this HeirFolder started.
   */
  async handleCallback(params: URLSearchParams): Promise<CallbackResult | null> {
    const state = params.get('state') ?? '';
    const pending = this.pending.get(state);
    if (!pending || pending.expires < this.now()) return null;
    this.pending.delete(state);
    const fail = (message: string) => {
      this.error = message;
      return { returnTo: pending.returnTo, ok: false, ...(pending.pick ? { picked: [] } : {}) };
    };
    if (params.get('error')) {
      return fail(params.get('error') === 'access_denied' ? 'Google Drive was not connected: access was not allowed.' : `Google sign-in failed: ${params.get('error')}`);
    }
    const code = params.get('code');
    if (!code || !this.client) return fail('Google sign-in failed: no code came back.');
    if (!(params.get('scope') ?? DRIVE_SCOPE).split(' ').includes(DRIVE_SCOPE)) {
      return fail('Google Drive was not connected: tick the box that lets HeirFolder see the files it creates.');
    }
    try {
      const tokens = await this.tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: pending.verifier,
        redirect_uri: pending.redirectUri,
      });
      if (typeof tokens.refresh_token !== 'string') return fail('Google sign-in failed: Google sent no refresh token.');
      if (pending.account && this.accountOf && typeof tokens.access_token === 'string') {
        const used = await this.accountOf(tokens.access_token).catch(() => null);
        if (used && used.toLowerCase() !== pending.account.toLowerCase()) {
          // Don't swap the account every other profile syncs with. Give this sign-in back.
          await this.revoke(tokens.refresh_token);
          return fail(`Pick the file while signed in to Google as ${pending.account}, the account HeirFolder is connected to.`);
        }
      }
      const saved: SavedToken = { refresh_token: tokens.refresh_token, scope: tokens.scope as string | undefined, savedAt: new Date(this.now()).toISOString() };
      await this.storage.write(TOKEN_FILE, JSON.stringify(saved, null, 2));
      this.keepAccess(tokens);
      this.error = null;
      const picked = (params.get('picked_file_ids') ?? '').split(',').map((id) => id.trim()).filter(Boolean);
      return { returnTo: pending.returnTo, ok: true, ...(pending.pick ? { picked } : {}) };
    } catch (err) {
      return fail(`Google sign-in failed: ${(err as Error).message}`);
    }
  }

  private keepAccess(tokens: Record<string, unknown>): void {
    if (typeof tokens.access_token === 'string') {
      const seconds = typeof tokens.expires_in === 'number' ? tokens.expires_in : 3600;
      // Renew a minute early, so a token never runs out halfway through a request.
      this.access = { token: tokens.access_token, expires: this.now() + (seconds - 60) * 1000 };
    }
  }

  private async tokenRequest(fields: Record<string, string>): Promise<Record<string, unknown>> {
    if (!this.client) throw new DriveError(401, 'Google sign-in is not set up');
    const body = new URLSearchParams({ client_id: this.client.clientId, ...fields });
    if (this.client.clientSecret) body.set('client_secret', this.client.clientSecret);
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoints.token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new DriveError(0, "Couldn't reach Google");
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const error = new DriveError(res.status, String(json.error_description ?? json.error ?? `Google answered ${res.status}`));
      (error as DriveError & { code?: unknown }).code = json.error;
      throw error;
    }
    return json;
  }

  /** An access token, renewed with the saved refresh token when needed. */
  token = async (fresh = false): Promise<string> => {
    if (!fresh && this.access && this.access.expires > this.now()) return this.access.token;
    const text = await this.storage.read(TOKEN_FILE);
    if (!text) throw new DriveError(401, 'Google Drive is not connected');
    const saved = JSON.parse(text) as SavedToken;
    try {
      const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: saved.refresh_token });
      this.keepAccess(tokens);
    } catch (err) {
      if ((err as { code?: unknown }).code === 'invalid_grant') {
        // Revoked, expired or the password changed: the saved token is no use any more.
        await this.storage.remove(TOKEN_FILE);
        this.access = null;
        this.error = 'Google sign-in has expired. Connect Google Drive again.';
        throw new DriveError(401, this.error);
      }
      throw err;
    }
    if (!this.access) throw new DriveError(401, 'Google sent no access token');
    return this.access.token;
  };

  async disconnect(): Promise<void> {
    const text = await this.storage.read(TOKEN_FILE);
    this.access = null;
    this.error = null;
    await this.storage.remove(TOKEN_FILE);
    if (!text) return;
    // Tell Google too, so the token stops working everywhere. If that fails, it's already gone from here.
    await this.revoke((JSON.parse(text) as SavedToken).refresh_token);
  }

  private async revoke(token: string): Promise<void> {
    await this.fetchImpl(this.endpoints.revoke, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }
}
