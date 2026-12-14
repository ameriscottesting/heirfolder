import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { DEFAULT_RATES_URL } from '../core/rate-feed.js';
import { ProfileRegistry } from './profiles.js';
import { RateUpdater } from '../core/rate-updater.js';
import type { StaticFiles } from './static-files.js';

export interface StartOptions {
  port: number;
  /** Everything lives in one folder: profiles.json plus one vault per profile. */
  dataDir: string;
  publicDir: string | StaticFiles;
  env?: NodeJS.ProcessEnv;
}

export class StartError extends Error {}

/**
 * Build the app from environment settings and start listening on localhost.
 * Shared by `npm start` (src/server/index.ts) and the Windows .exe (src/server/launcher.ts).
 */
export async function startServer({ port, dataDir, publicDir, env = process.env }: StartOptions): Promise<{ server: Server; profiles: ProfileRegistry }> {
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

  const server = createApp({
    profiles,
    publicDir,
    today,
    rateUpdaterFor: (store) =>
      new RateUpdater({
        url: ratesUrl,
        timeoutMs: ratesTimeoutMs,
        today,
        getRates: () => store.read().rates,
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
  return { server, profiles };
}
