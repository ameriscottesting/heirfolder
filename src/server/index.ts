import { resolve } from 'node:path';
import { startServer, StartError } from './start.js';

// `npm start`: runs from the source folder, with the data folder inside it (or KINFOLIO_DATA_DIR).
const port = Number(process.env.PORT ?? 4310);
const dataDir = resolve(process.env.KINFOLIO_DATA_DIR ?? 'data');

try {
  const { profiles } = await startServer({ port, dataDir, publicDir: resolve('public') });
  // No profiles yet is fine: the launch screen then offers to create the first one.
  const names = (await profiles.list()).map((p) => p.name);
  console.log(`HeirFolder running at http://localhost:${port}`);
  console.log(`Data folder: ${dataDir}`);
  console.log(names.length ? `Profiles: ${names.join(', ')}` : 'No profiles yet: open the page to create one.');
} catch (err) {
  console.error(err instanceof StartError ? err.message : err);
  process.exit(1);
}
