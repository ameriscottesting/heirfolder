import { DriveError } from './drive.js';
import type { Storage } from './storage.js';
import { SyncError, type DriveAccount } from './sync.js';

/**
 * The Google account on a phone. The phone does the signing in, through HeirFolder's native plugin,
 * and hands back short-lived access tokens: on Android Google Identity Services
 * (mobile/android/.../GoogleDrivePlugin.java), which keeps the permission itself; on iPhone OAuth
 * with PKCE in Apple's sign-in sheet (mobile/ios/App/App/KinfolioGooglePlugin.swift), which keeps the
 * refresh token in the Keychain. Either way the web app stores no Google credential, and a new
 * token can be asked for silently whenever one runs out.
 *
 * HeirFolder remembers only that someone connected (google-account.json, with the time), so it
 * doesn't ask Android when nobody has.
 */

export const ACCOUNT_FILE = 'google-account.json';

/** What the native plugin offers. Tests use a stand-in that talks to the fake Google. */
export interface GoogleBridge {
  /**
   * An access token for drive.file. `interactive: false` never shows anything and rejects with
   * code "consent-required" if the person hasn't allowed it. `clearToken`: a token Drive refused.
   */
  authorize(options: { interactive: boolean; clearToken?: string; pick?: boolean }): Promise<{ accessToken: string; pickedFileIds?: string[] }>;
}

interface BridgeError {
  code?: string;
  message?: string;
}

export class PhoneGoogleAccount implements DriveAccount {
  private access: { token: string; expires: number } | null = null;
  private error: string | null = null;

  constructor(
    private readonly storage: Storage,
    private readonly bridge: GoogleBridge,
    private readonly revokeUrl: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly now: () => number = Date.now,
  ) {}

  lastError(): string | null {
    return this.error;
  }

  connected(): Promise<boolean> {
    return this.storage.exists(ACCOUNT_FILE);
  }

  private keep(token: string): string {
    // Google's tokens last an hour; ask again a little before that.
    this.access = { token, expires: this.now() + 50 * 60_000 };
    return token;
  }

  async connect(): Promise<void> {
    try {
      const { accessToken } = await this.bridge.authorize({ interactive: true });
      this.keep(accessToken);
    } catch (err) {
      const { code, message } = err as BridgeError;
      this.error = code === 'consent-refused' || code === 'scope-missing'
        ? message ?? 'Google Drive was not connected.'
        : `Google sign-in failed: ${message ?? 'unknown error'}`;
      throw new SyncError(409, this.error);
    }
    this.error = null;
    await this.storage.write(ACCOUNT_FILE, JSON.stringify({ connectedAt: new Date(this.now()).toISOString() }));
  }

  /**
   * Google's file picker (it signs in too), to choose a vault someone shared with this account.
   * Returns the ids of the files picked.
   */
  async pick(): Promise<string[]> {
    let result: { accessToken: string; pickedFileIds?: string[] };
    try {
      result = await this.bridge.authorize({ interactive: true, pick: true });
    } catch (err) {
      const { code, message } = err as BridgeError;
      if (code === 'pick-unsupported') {
        throw new SyncError(409, 'Google’s file picker isn’t available on this phone. Pick the shared vault once in HeirFolder on a computer or another phone with the same Google account, then try again here.');
      }
      throw new SyncError(409, code === 'consent-refused' || code === 'scope-missing' ? message ?? 'Nothing was picked.' : `Google’s file picker failed: ${message ?? 'unknown error'}`);
    }
    this.keep(result.accessToken);
    this.error = null;
    await this.storage.write(ACCOUNT_FILE, JSON.stringify({ connectedAt: new Date(this.now()).toISOString() }));
    return result.pickedFileIds ?? [];
  }

  token = async (fresh = false): Promise<string> => {
    if (!fresh && this.access && this.access.expires > this.now()) return this.access.token;
    if (!(await this.connected())) throw new DriveError(401, 'Google Drive is not connected');
    try {
      const { accessToken } = await this.bridge.authorize({ interactive: false, clearToken: fresh ? this.access?.token : undefined });
      return this.keep(accessToken);
    } catch (err) {
      const { code, message } = err as BridgeError;
      if (code === 'consent-required') {
        // The permission was taken back (or the account removed from the phone).
        await this.storage.remove(ACCOUNT_FILE);
        this.access = null;
        this.error = 'Google sign-in has expired. Connect Google Drive again.';
        throw new DriveError(401, this.error);
      }
      throw new DriveError(0, message ?? "Couldn't reach Google");
    }
  };

  async disconnect(): Promise<void> {
    let token = this.access?.token;
    if (!token && (await this.connected())) {
      token = await this.bridge.authorize({ interactive: false }).then((r) => r.accessToken, () => undefined);
    }
    this.access = null;
    this.error = null;
    await this.storage.remove(ACCOUNT_FILE);
    // Revoking the token takes back the permission itself, so the phone asks again next time.
    if (token) {
      await this.fetchImpl(this.revokeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `token=${encodeURIComponent(token)}`,
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    }
  }
}
