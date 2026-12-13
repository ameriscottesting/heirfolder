import { toRateString } from '../shared/money.js';
import type { ExchangeRates } from '../shared/types.js';

/**
 * Fetches current exchange rates from a public rate service.
 *
 * The default is Frankfurter (https://frankfurter.dev): free, no API key, no quota, open source,
 * with rates from central banks (COP comes from Banco de la República). The URL is configurable,
 * and two response shapes are understood, so you can point Kinfolio at a self-hosted Frankfurter
 * or at ExchangeRate-API's open endpoint without code changes:
 *
 * - Frankfurter v2:      [{ "date": "2026-12-11", "base": "USD", "quote": "GBP", "rate": 0.79 }, ...]
 * - Classic object form: { "base": "USD", "date": "2026-12-11", "rates": { "GBP": 0.79, "COP": 4012.5 } }
 *   (Frankfurter v1 uses this; ExchangeRate-API uses "base_code" and "time_last_update_unix" instead.)
 */
export const DEFAULT_RATES_URL = 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=GBP,COP';

const NEEDED = ['GBP', 'COP'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class RateFetchError extends Error {}

export interface FetchRatesOptions {
  timeoutMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

export async function fetchUsdRates(url: string, { timeoutMs = 5_000, fetchImpl = fetch }: FetchRatesOptions = {}): Promise<ExchangeRates> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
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
  return parseUsdRates(body);
}

/** Turn a rate service response into vault rates, or throw RateFetchError explaining what's wrong. */
export function parseUsdRates(body: unknown): ExchangeRates {
  const { rates, dates } = Array.isArray(body) ? readRows(body) : readObject(body);
  const usdTo: ExchangeRates['usdTo'] = { USD: '1', GBP: '', COP: '' };
  for (const c of NEEDED) {
    const value = rates[c];
    if (value === undefined) throw new RateFetchError(`The rate service didn't include ${c}`);
    try {
      usdTo[c] = toRateString(value);
    } catch (err) {
      throw new RateFetchError(`The rate service sent an unusable ${c} rate (${(err as Error).message})`);
    }
  }
  // Rows can carry different dates (a source that didn't publish today carries its last rate
  // forward). Use the oldest, so the stale-rates warning is never too optimistic.
  const asOfs = NEEDED.map((c) => dates[c]);
  if (asOfs.some((d) => d === undefined || !DATE.test(d))) {
    throw new RateFetchError("The rate service didn't say which date its rates are for");
  }
  return { asOf: (asOfs as string[]).sort()[0], usdTo };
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
