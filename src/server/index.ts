import { resolve } from 'node:path';
import { createApp } from './app.js';
import { DEFAULT_RATES_URL } from './rate-feed.js';
import { ProfileRegistry } from './profiles.js';
import { RateUpdater } from './rate-updater.js';

const port = Number(process.env.PORT ?? 4310);
// Everything lives in one folder inside the install: data/profiles.json plus one vault per profile.
const dataDir = resolve(process.env.KINFOLIO_DATA_DIR ?? 'data');
const fixedToday = process.env.KINFOLIO_TODAY;
const maxProfiles = process.env.KINFOLIO_MAX_PROFILES ? Number(process.env.KINFOLIO_MAX_PROFILES) : undefined;

const profiles = new ProfileRegistry(dataDir, { maxProfiles });
// No profiles yet is fine: the launch screen then offers to create the first one.
const names = profiles.list().map((p) => p.name);

const today = () => fixedToday ?? new Date().toISOString().slice(0, 10);

// Exchange rates are fetched when the owner signs in. Set KINFOLIO_RATES_URL to use another
// service (see src/server/rate-feed.ts for the formats it understands), or to "off" to disable.
const ratesSetting = (process.env.KINFOLIO_RATES_URL ?? DEFAULT_RATES_URL).trim();
const ratesUrl = ratesSetting.toLowerCase() === 'off' ? null : ratesSetting;
if (ratesUrl && !/^https?:\/\//.test(ratesUrl)) {
  console.error(`KINFOLIO_RATES_URL must start with http:// or https://, or be "off". Got: ${ratesUrl}`);
  process.exit(1);
}
const ratesTimeoutMs = Number(process.env.KINFOLIO_RATES_TIMEOUT_MS ?? 5_000);

const app = createApp({
  profiles,
  publicDir: resolve('public'),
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
app.listen(port, '127.0.0.1', () => {
  console.log(`Kinfolio running at http://localhost:${port}`);
  console.log(`Data folder: ${dataDir}`);
  console.log(names.length ? `Profiles: ${names.join(', ')}` : 'No profiles yet: open the page to create one.');
});
