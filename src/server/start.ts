import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { DEFAULT_RATES_URL } from '../core/rate-feed.js';
import { ProfileRegistry } from './profiles.js';
import { RateUpdater } from '../core/rate-updater.js';
import { SyncEngine } from '../core/sync.js';
import { SharedCopies } from '../core/shared-copies.js';
import { DriveClient } from '../core/drive.js';
import { GOOGLE_DRIVE } from '../core/drive.js';
import { GOOGLE_ENDPOINTS, GoogleAuth, loadGoogleClient, type GoogleClient } from './google-auth.js';
import { FolderStorage } from './node-storage.js';
import type { StaticFiles } from './static-files.js';

export interface StartOptions {
  port: number;
  /** Everything lives in one folder: profiles.json plus one vault per profile. */
  dataDir: string;
  publicDir: string | StaticFiles;
  env?: NodeJS.ProcessEnv;
  /** The Google client that came with the app, used when the person hasn't set up their own. */
  googleClient?: GoogleClient | null;
}

export interface StartedServer {
  server: Server;
  profiles: ProfileRegistry;
  sync: SyncEngine;
}

export class StartError extends Error {}

/**
 * Build the app from environment settings and start listening on localhost.
 * Shared by `npm start` (src/server/index.ts) and the Windows .exe (src/server/launcher.ts).
 */
export async function startServer({ port, dataDir, publicDir, env = process.env, googleClient = null }: StartOptions): Promise<StartedServer> {
  const fixedToday = env.KINFOLIO_TODAY;
  const maxProfiles = env.KINFOLIO_MAX_PROFILES ? Number(env.KINFOLIO_MAX_PROFILES) : undefined;
  const profiles = new ProfileRegistry(resolve(dataDir), { maxProfiles });
  const today = () => fixedToday ?? new Date().toISOString().slice(0, 10);

  // Exchange rates are fetched when the owner signs in. Set KINFOLIO_RATES_URL to use another
  // service (see src/core/rate-feed.ts for the formats it understands), or to "off" to disable.
  const ratesSetting = (env.KINFOLIO_RATES_URL ?? DEFAULT_RATES_URL).trim();
  const ratesUrl = ratesSetting.toLowerCase() === 'off' ? null : ratesSetting;
  if (ratesUrl && !/^https?:\/\//.test(ratesUrl)) {
    throw new StartError(`KINFOLIO_RATES_URL must start with http:// or https://, or be "off". Got: ${ratesUrl}`);
  }
  const ratesTimeoutMs = Number(env.KINFOLIO_RATES_TIMEOUT_MS ?? 5_000);

  // Google Drive sync. Sign-in needs a Google client: the one built in to the released .exe, or
  // data/google-client.json (see docs/GOOGLE-SETUP.md). Without one, Settings explains how to set it up. KINFOLIO_GOOGLE_BASE_URL
  // points every Google address at a stand-in, for tests.
  const storage = new FolderStorage(resolve(dataDir));
  let client;
  try {
    client = await loadGoogleClient(storage, env, googleClient);
  } catch (err) {
    throw new StartError((err as Error).message);
  }
  const fake = env.KINFOLIO_GOOGLE_BASE_URL?.replace(/\/$/, '');
  const driveEndpoints = fake ? { api: `${fake}/drive/v3`, upload: `${fake}/upload/drive/v3` } : GOOGLE_DRIVE;
  let engine: SyncEngine | undefined;
  const auth = new GoogleAuth({
    storage,
    client,
    endpoints: fake ? { auth: `${fake}/o/oauth2/v2/auth`, token: `${fake}/token`, revoke: `${fake}/revoke` } : GOOGLE_ENDPOINTS,
    accountOf: (token) => new DriveClient(async () => token, { endpoints: driveEndpoints }).accountEmail(),
    connectedAccount: async () => (engine ? (await engine.status('')).account : null),
  });
  engine = new SyncEngine({
    storage,
    profiles,
    account: auth,
    drive: { endpoints: driveEndpoints },
    pushDelayMs: env.KINFOLIO_SYNC_DELAY_MS ? Number(env.KINFOLIO_SYNC_DELAY_MS) : undefined,
  });
  const shared = new SharedCopies({ storage, profiles, account: auth, drive: { endpoints: driveEndpoints } });

  const server = createApp({
    profiles,
    publicDir,
    today,
    sync: { engine, auth, shared },
    rateUpdaterFor: (store) =>
      new RateUpdater({
        url: ratesUrl,
        timeoutMs: ratesTimeoutMs,
        today,
        getRates: () => store.read().rates,
        getCurrencies: () => {
          const { rates, assets, settings } = store.read();
          return [...Object.keys(rates.usdTo), ...assets.map((a) => a.currency), settings.reportingCurrency];
        },
        saveRates: (rates) => store.update((d) => void (d.rates = rates)),
      }),
  });

  // Bind to localhost only: this is a personal tool, not something to expose to a network.
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolveListen();
    });
  });
  return { server, profiles, sync: engine };
}
