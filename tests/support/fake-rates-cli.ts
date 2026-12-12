import { startFakeRatesServer } from './fake-rates-server';

/** Run the fake rate service on its own; Playwright starts this next to the app. */
const port = Number(process.env.FAKE_RATES_PORT ?? 4398);
const fake = await startFakeRatesServer(port);
console.log(`Fake rate service at ${fake.url}`);
