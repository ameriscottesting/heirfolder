import { toRateString } from '../shared/money.js';
import type { ExchangeRates } from '../shared/types.js';

/**
 * Fetches current exchange rates from a public rate service, for the currencies a vault uses.
 *
 * The default is Frankfurter (https://frankfurter.dev): free, no API key, no quota, open source,
 * with rates for 200+ currencies from central banks and other official sources. The URL is configurable,
 * and two response shapes are understood, so you can point HeirFolder at a self-hosted Frankfurter
 * or at ExchangeRate-API's open endpoint without code changes:
 *
 * - Frankfurter v2:      [{ "date": "2026-12-11", "base": "USD", "quote": "GBP", "rate": 0.79 }, ...]
 * - Classic object form: { "base": "USD", "date": "2026-12-11", "rates": { "GBP": 0.79, "COP": 4012.5 } }
 *   (Frankfurter v1 uses this; ExchangeRate-API uses "base_code" and "time_last_update_unix" instead.)
 */
export const DEFAULT_RATES_URL = 'https://api.frankfurter.dev/v2/rates?base=USD';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class RateFetchError extends Error {}

export interface FetchRatesOptions {
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

/**
 * The service URL asking for just these currencies: Frankfurter's `quotes` parameter is set (or
 * replaced) to the list. Services that ignore it, like ExchangeRate-API, simply send every rate.
 */
export function urlFor(url: string, currencies: readonly string[]): string {
  const u = new URL(url);
  u.searchParams.delete('symbols');
  u.searchParams.set('quotes', [...currencies].sort().join(','));
  return u.toString().replace(/%2C/g, ',');
}

/**
 * Fetch today's rates for the given currencies (USD is always 1 and needn't be asked for).
 * A currency the service doesn't have is simply left out of the result; the caller compares
 * with what it asked for. Throws RateFetchError if the service has none of them.
 */
export async function fetchUsdRates(
  url: string,
  currencies: readonly string[],
  { timeoutMs = 5_000, fetchImpl = fetch }: FetchRatesOptions = {},
): Promise<ExchangeRates> {
  let res: Response;
  try {
    res = await fetchImpl(urlFor(url, currencies), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new RateFetchError(`The rate service didn't answer within ${timeoutMs / 1000} seconds`);
    }
    throw new RateFetchError("Couldn't reach the rate service. Check your internet connection");
  }
  if (!res.ok) throw new RateFetchError(`The rate service answered with an error (HTTP ${res.status})`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new RateFetchError("The rate service sent something that isn't JSON");
  }
  return parseUsdRates(body, currencies);
}

/**
 * Turn a rate service response into vault rates for the wanted currencies, or throw
 * RateFetchError explaining what's wrong. Wanted currencies the response lacks are left out;
 * other currencies in the response are ignored.
 */
export function parseUsdRates(body: unknown, wanted: readonly string[]): ExchangeRates {
  const { rates, dates } = Array.isArray(body) ? readRows(body) : readObject(body);
  const usdTo: ExchangeRates['usdTo'] = { USD: '1' };
  const found = wanted.filter((c) => c !== 'USD' && rates[c] !== undefined);
  if (wanted.some((c) => c !== 'USD') && found.length === 0) {
    throw new RateFetchError(`The rate service didn't include ${wanted.filter((c) => c !== 'USD').join(', ')}`);
  }
  for (const c of found) {
    const value = rates[c];
    try {
      usdTo[c] = toRateString(value);
    } catch (err) {
      throw new RateFetchError(`The rate service sent an unusable ${c} rate (${(err as Error).message})`);
    }
  }
  // Rows can carry different dates (a source that didn't publish today carries its last rate
  // forward). Use the oldest, so the stale-rates warning is never too optimistic.
  const asOfs = found.map((c) => dates[c]);
  if (asOfs.some((d) => d === undefined || !DATE.test(d))) {
    throw new RateFetchError("The rate service didn't say which date its rates are for");
  }
  return { asOf: (asOfs as string[]).sort()[0] ?? '', usdTo };
}

type Parsed = { rates: Record<string, number>; dates: Record<string, string> };

function readRows(rows: unknown[]): Parsed {
  const parsed: Parsed = { rates: {}, dates: {} };
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const { base, quote, rate, date } = row as Record<string, unknown>;
    if (typeof quote !== 'string' || typeof rate !== 'number') continue;
    if (String(base).toUpperCase() !== 'USD') throw new RateFetchError('The rate service sent rates that are not based on USD');
    parsed.rates[quote.toUpperCase()] = rate;
    if (typeof date === 'string') parsed.dates[quote.toUpperCase()] = date;
  }
  return parsed;
}

function readObject(body: unknown): Parsed {
  if (typeof body !== 'object' || body === null) throw new RateFetchError('The rate service sent an unexpected response');
  const b = body as Record<string, unknown>;
  const base = b.base ?? b.base_code;
  if (String(base).toUpperCase() !== 'USD') throw new RateFetchError('The rate service sent rates that are not based on USD');
  if (typeof b.rates !== 'object' || b.rates === null) throw new RateFetchError('The rate service sent an unexpected response');
  let date = typeof b.date === 'string' ? b.date : undefined;
  if (!date && typeof b.time_last_update_unix === 'number') {
    date = new Date(b.time_last_update_unix * 1000).toISOString().slice(0, 10);
  }
  const rates: Record<string, number> = {};
  const dates: Record<string, string> = {};
  for (const [k, v] of Object.entries(b.rates as Record<string, unknown>)) {
    if (typeof v !== 'number') continue;
    rates[k.toUpperCase()] = v;
    if (date) dates[k.toUpperCase()] = date;
  }
  return { rates, dates };
}
