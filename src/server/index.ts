import { resolve } from 'node:path';
import { createApp } from './app.js';
import { DEFAULT_RATES_URL } from './rate-feed.js';
import { RateUpdater } from './rate-updater.js';
import { VaultStore } from './vault-store.js';

const port = Number(process.env.PORT ?? 4310);
const vaultPath = resolve(process.env.KINFOLIO_VAULT ?? 'data/vault.kinfolio.json');
const fixedToday = process.env.KINFOLIO_TODAY;

const store = new VaultStore(vaultPath);
if (!store.exists()) {
  console.error(`No vault at ${vaultPath}.\nRun "npm run vault:new" to create yours, or "npm run vault:demo" for sample data.`);
  process.exit(1);
}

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

const rateUpdater = new RateUpdater({
  url: ratesUrl,
  timeoutMs: ratesTimeoutMs,
  today,
  getRates: () => store.read().rates,
  saveRates: (rates) => store.update((d) => void (d.rates = rates)),
});

const app = createApp({ store, publicDir: resolve('public'), today, rateUpdater });

// Bind to localhost only: this is a personal tool, not something to expose to a network.
app.listen(port, '127.0.0.1', () => {
  console.log(`Kinfolio running at http://localhost:${port} (vault: ${vaultPath})`);
});
