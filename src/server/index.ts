import { resolve } from 'node:path';
import { createApp } from './app.js';
import { VaultStore } from './vault-store.js';

const port = Number(process.env.PORT ?? 4310);
const vaultPath = resolve(process.env.KINFOLIO_VAULT ?? 'data/vault.kinfolio.json');
const fixedToday = process.env.KINFOLIO_TODAY;

const store = new VaultStore(vaultPath);
if (!store.exists()) {
  console.error(`No vault at ${vaultPath}.\nRun "npm run vault:new" to create yours, or "npm run vault:demo" for sample data.`);
  process.exit(1);
}

const app = createApp({
  store,
  publicDir: resolve('public'),
  today: () => fixedToday ?? new Date().toISOString().slice(0, 10),
});

// Bind to localhost only: this is a personal tool, not something to expose to a network.
app.listen(port, '127.0.0.1', () => {
  console.log(`Kinfolio running at http://localhost:${port} (vault: ${vaultPath})`);
});
