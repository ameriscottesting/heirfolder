import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { toRateString } from '../../src/shared/money';
import { fetchUsdRates, parseUsdRates, RateFetchError, urlFor } from '../../src/core/rate-feed';
import { RateUpdater } from '../../src/core/rate-updater';
import type { ExchangeRates } from '../../src/shared/types';
import { frankfurterRows, ratesRows, startFakeRatesServer, type FakeRatesServer } from '../support/fake-rates-server';

describe('toRateString', () => {
  const cases: [number, string][] = [
    [0.79, '0.79'],
    [4012.5, '4012.5'],
    [4000, '4000'],
    [0.7912345, '0.791235'], // half rounds away from zero at the 6th decimal
    [0.7912344, '0.791234'],
    [3876.123456789, '3876.123457'],
    [0.0000005, '0.000001'],
  ];
  for (const [input, expected] of cases) {
    test(`${input} → "${expected}"`, () => assert.equal(toRateString(input), expected));
  }
  for (const bad of [0, -1, NaN, Infinity, 0.0000004, 1e-9, 1e25]) {
    test(`rejects ${bad}`, () => assert.throws(() => toRateString(bad), RangeError));
  }
});

const GBP_COP = ['GBP', 'COP'];

describe('parseUsdRates', () => {
  test('reads Frankfurter v2 rows', () => {
    assert.deepEqual(parseUsdRates(frankfurterRows('2026-12-11', 0.7421, 3876.12), GBP_COP), {
      asOf: '2026-12-11',
      usdTo: { USD: '1', GBP: '0.7421', COP: '3876.12' },
    });
  });

  test('uses the oldest date when sources published on different days', () => {
    const rows = [
      { date: '2026-12-10', base: 'USD', quote: 'COP', rate: 3900 },
      { date: '2026-12-11', base: 'USD', quote: 'GBP', rate: 0.74 },
    ];
    assert.equal(parseUsdRates(rows, GBP_COP).asOf, '2026-12-10');
  });

  test('ignores currencies it does not need and lowercase codes', () => {
    const rows = [...frankfurterRows('2026-12-11', 0.74, 3900), { date: '2026-12-11', base: 'usd', quote: 'eur', rate: 0.9 }];
    assert.deepEqual(parseUsdRates(rows, GBP_COP).usdTo, { USD: '1', GBP: '0.74', COP: '3900' });
  });

  test('reads the classic { base, date, rates } shape (Frankfurter v1)', () => {
    const body = { amount: 1, base: 'USD', date: '2026-12-11', rates: { GBP: 0.74, COP: 3900.5, EUR: 0.9 } };
    assert.deepEqual(parseUsdRates(body, GBP_COP), { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.74', COP: '3900.5' } });
  });

  test("reads ExchangeRate-API's open endpoint shape", () => {
    const body = { result: 'success', base_code: 'USD', time_last_update_unix: 1_796_947_201, rates: { USD: 1, GBP: 0.74, COP: 3900 } };
    assert.deepEqual(parseUsdRates(body, GBP_COP), { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.74', COP: '3900' } });
  });

  test('a currency the service lacks is left out, not an error', () => {
    const rows = [{ date: '2026-12-11', base: 'USD', quote: 'GBP', rate: 0.74 }];
    assert.deepEqual(parseUsdRates(rows, GBP_COP), { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.74' } });
  });

  test('reads any currency asked for', () => {
    const rows = ratesRows('2026-12-11', { EUR: 0.92, JPY: 151.25, KWD: 0.3071, CHF: 0.88 });
    assert.deepEqual(parseUsdRates(rows, ['EUR', 'JPY', 'KWD']).usdTo, { USD: '1', EUR: '0.92', JPY: '151.25', KWD: '0.3071' });
  });

  test('the URL asks for exactly the currencies wanted', () => {
    assert.equal(urlFor('https://api.frankfurter.dev/v2/rates?base=USD', ['JPY', 'EUR']), 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,JPY');
    assert.equal(urlFor('https://api.frankfurter.dev/v2/rates?base=USD&quotes=GBP,COP', ['EUR']), 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR');
    assert.equal(urlFor('https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP', ['EUR']), 'https://api.frankfurter.dev/v1/latest?base=USD&quotes=EUR');
  });

  const invalid: [string, unknown, RegExp][] = [
    ['none of the currencies is there', [{ date: '2026-12-11', base: 'USD', quote: 'EUR', rate: 0.9 }], /didn't include GBP, COP/],
    ['the base is not USD', [{ date: '2026-12-11', base: 'EUR', quote: 'GBP', rate: 0.85 }], /not based on USD/],
    ['a rate is zero', frankfurterRows('2026-12-11', 0, 3900), /unusable GBP rate/],
    ['a rate is negative', frankfurterRows('2026-12-11', 0.74, -1), /unusable COP rate/],
    ['a date is missing', [{ base: 'USD', quote: 'GBP', rate: 0.74 }, { date: '2026-12-11', base: 'USD', quote: 'COP', rate: 3900 }], /which date/],
    ['a date is malformed', frankfurterRows('11/12/2026', 0.74, 3900), /which date/],
    ['it is an empty list', [], /didn't include GBP, COP/],
    ['it is not an object', 'hello', /unexpected response/],
    ['it is null', null, /unexpected response/],
    ['an object has no rates', { base: 'USD', date: '2026-12-11' }, /unexpected response/],
  ];
  for (const [name, body, message] of invalid) {
    test(`rejects a response where ${name}`, () => {
      assert.throws(() => parseUsdRates(body, GBP_COP), (err: Error) => err instanceof RateFetchError && message.test(err.message));
    });
  }
});

describe('fetchUsdRates against the fake service', () => {
  let fake: FakeRatesServer;
  before(async () => (fake = await startFakeRatesServer()));
  after(() => fake.close());
  beforeEach(() => fake.reset());

  test('returns parsed rates', async () => {
    fake.set({ body: frankfurterRows('2026-12-11', 0.7421, 3876.12) });
    assert.deepEqual(await fetchUsdRates(fake.url, GBP_COP), { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.7421', COP: '3876.12' } });
  });

  test('explains an HTTP error', async () => {
    fake.set({ status: 503, body: { message: 'down' } });
    await assert.rejects(fetchUsdRates(fake.url, GBP_COP), /HTTP 503/);
  });

  test('explains a response that is not JSON', async () => {
    fake.set({ body: '<html>maintenance</html>' });
    await assert.rejects(fetchUsdRates(fake.url, GBP_COP), /isn't JSON/);
  });

  test('gives up after the timeout', async () => {
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900), delayMs: 1_000 });
    await assert.rejects(fetchUsdRates(fake.url, GBP_COP, { timeoutMs: 100 }), /didn't answer within 0.1 seconds/);
  });

  test('explains a service that cannot be reached', async () => {
    await assert.rejects(fetchUsdRates('http://127.0.0.1:1/v2/rates', GBP_COP), /Couldn't reach the rate service/);
  });
});

describe('RateUpdater', () => {
  let fake: FakeRatesServer;
  let saved: ExchangeRates;
  /** Currencies items use beyond the saved rates. */
  let extra: string[] = [];
  const make = (url: string | null = fake.url) =>
    new RateUpdater({
      url,
      timeoutMs: 200,
      today: () => '2026-12-12',
      now: () => new Date('2026-12-12T09:30:00Z'),
      getRates: () => saved,
      getCurrencies: () => [...Object.keys(saved.usdTo), ...extra],
      saveRates: (r) => void (saved = r),
    });

  before(async () => (fake = await startFakeRatesServer()));
  after(() => fake.close());
  beforeEach(() => {
    fake.reset();
    extra = [];
    saved = { asOf: '2026-11-28', usdTo: { USD: '1', GBP: '0.79', COP: '4000' } };
  });

  test('saves newer rates', async () => {
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900) });
    const status = await make().update();
    assert.equal(status.state, 'updated');
    assert.equal(status.checkedAt, '2026-12-12T09:30:00.000Z');
    assert.equal(status.source, '127.0.0.1:' + new URL(fake.url).port);
    assert.deepEqual(saved, { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.74', COP: '3900' } });
  });

  test('keeps rates for currencies the service did not send, e.g. one typed in by hand', async () => {
    saved = { ...saved, usdTo: { ...saved.usdTo, XCG: '1.79' } };
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900) });
    const status = await make().update();
    assert.deepEqual(saved, { asOf: '2026-12-11', usdTo: { USD: '1', GBP: '0.74', COP: '3900', XCG: '1.79' } });
    assert.match(status.message, /no rate for XCG, so your own rate is kept/);
    assert.deepEqual(status.missing, []);
  });

  test('asks only for the currencies in use, and fetches a new one an item uses', async () => {
    extra = ['JPY', 'EUR'];
    fake.set({ body: ratesRows('2026-12-11', { GBP: 0.74, COP: 3900, JPY: 151, EUR: 0.92, CHF: 0.88 }) });
    const status = await make().update();
    assert.deepEqual(fake.lastQuotes(), ['COP', 'EUR', 'GBP', 'JPY']);
    assert.deepEqual(saved.usdTo, { USD: '1', GBP: '0.74', COP: '3900', JPY: '151', EUR: '0.92' });
    assert.equal(status.state, 'updated');
  });

  test('a currency with no rate anywhere is named, so the owner can type it in', async () => {
    extra = ['XCG'];
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900) });
    const status = await make().update();
    assert.equal(status.state, 'updated');
    assert.deepEqual(status.missing, ['XCG']);
    assert.match(status.message, /has no rate for XCG: type it in under Exchange rates/);
  });

  test('rates for a new currency are added even when the others are not newer', async () => {
    extra = ['EUR'];
    fake.set({ body: ratesRows('2026-11-28', { GBP: 0.5, COP: 1, EUR: 0.92 }) });
    const status = await make().update();
    assert.equal(status.state, 'updated');
    assert.match(status.message, /Added rates for EUR/);
    // The saved rates (same date) are kept, and so is their date.
    assert.deepEqual(saved, { asOf: '2026-11-28', usdTo: { USD: '1', GBP: '0.79', COP: '4000', EUR: '0.92' } });
  });

  test('with only US dollars in use there is nothing to fetch', async () => {
    saved = { asOf: '2026-11-28', usdTo: { USD: '1' } };
    const before = fake.hits();
    const status = await make().update();
    assert.equal(status.state, 'current');
    assert.equal(fake.hits(), before);
  });

  test('keeps saved rates that are as new or newer, e.g. typed in by hand', async () => {
    fake.set({ body: frankfurterRows('2026-11-28', 0.5, 1) });
    const status = await make().update();
    assert.equal(status.state, 'current');
    assert.equal(saved.usdTo.GBP, '0.79');
  });

  test('keeps saved rates and says why when the service fails', async () => {
    fake.set({ status: 500, body: {} });
    const status = await make().update();
    assert.equal(status.state, 'failed');
    assert.match(status.message, /HTTP 500.*saved rates from 2026-11-28 are still in use/);
    assert.equal(saved.asOf, '2026-11-28');
  });

  test('does not fail when the service is slow; it times out and keeps saved rates', async () => {
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900), delayMs: 1_000 });
    const status = await make().update();
    assert.equal(status.state, 'failed');
    assert.match(status.message, /didn't answer/);
    assert.equal(saved.asOf, '2026-11-28');
  });

  test('rejects rates dated in the future', async () => {
    fake.set({ body: frankfurterRows('2026-12-13', 0.74, 3900) });
    const status = await make().update();
    assert.equal(status.state, 'failed');
    assert.match(status.message, /in the future/);
  });

  test('shares one request between overlapping calls', async () => {
    fake.set({ body: frankfurterRows('2026-12-11', 0.74, 3900), delayMs: 50 });
    const before = fake.hits();
    const updater = make();
    const [a, b] = await Promise.all([updater.update(), updater.update()]);
    assert.equal(fake.hits() - before, 1);
    assert.equal(a, b);
  });

  test('does nothing when turned off', async () => {
    const before = fake.hits();
    const status = await make(null).update();
    assert.equal(status.state, 'off');
    assert.equal(fake.hits(), before);
  });

  test('starts as "never" until the first sign-in', () => {
    assert.equal(make().status().state, 'never');
  });
});
