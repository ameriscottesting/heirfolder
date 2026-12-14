import { startFakeGoogle } from './fake-google-server';

/** Run the fake Google on its own; Playwright starts this next to the sync test server. */
const fake = await startFakeGoogle(Number(process.env.FAKE_GOOGLE_PORT ?? 4395));
console.log(`Fake Google at ${fake.url}`);
