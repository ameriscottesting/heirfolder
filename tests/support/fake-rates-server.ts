import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * An offline stand-in for the exchange rate service (Frankfurter v2's /v2/rates), so no test
 * ever depends on the internet or on today's real rates.
 *
 * Tests choose what it answers by sending a scenario to its control endpoint:
 *   PUT    /__scenario  { "status": 200, "body": [...], "delayMs": 0 }   (body may also be a raw string)
 *   DELETE /__scenario  back to the default
 *   GET    /__hits      { "hits": n, "lastQuotes": [...] }: how many rate requests it has served,
 *                        and which currencies the last one asked for
 * Like the real service, it answers only with the currencies asked for in `quotes`.
 * Anything else returns the current scenario.
 */
export interface RateScenario {
  status?: number;
  /** JSON to send, or a string to send as-is (to test responses that aren't JSON). */
  body?: unknown;
  /** Wait this long before answering, to test timeouts. */
  delayMs?: number;
}

/** Frankfurter v2 rows for one date, for any currencies: ratesRows('2026-12-11', { EUR: 0.92, JPY: 150 }). */
export function ratesRows(date: string, rates: Record<string, number>): unknown[] {
  return Object.entries(rates).map(([quote, rate]) => ({ date, base: 'USD', quote, rate }));
}

/** Frankfurter v2 rows for one date. */
export function frankfurterRows(date: string, gbp: number, cop: number): unknown[] {
  return [
    { date, base: 'USD', quote: 'COP', rate: cop },
    { date, base: 'USD', quote: 'GBP', rate: gbp },
  ];
}

/**
 * By default the fake serves rates dated *before* the demo vault's (2026-11-28), so signing in
 * leaves the seeded rates alone and the exact figures the baseline tests check don't move.
 */
export const DEFAULT_SCENARIO: RateScenario = { status: 200, body: frankfurterRows('2026-11-20', 0.78, 3950) };

export interface FakeRatesServer {
  url: string;
  /** Number of rate requests served (control calls aren't counted). */
  hits: () => number;
  /** The currencies the last rate request asked for. */
  lastQuotes: () => string[];
  set: (scenario: RateScenario) => void;
  reset: () => void;
  close: () => Promise<void>;
}

export async function startFakeRatesServer(port = 0): Promise<FakeRatesServer> {
  let scenario: RateScenario = DEFAULT_SCENARIO;
  let hits = 0;
  let lastQuotes: string[] = [];
  const server: Server = createServer(async (req, res) => {
    if (req.url === '/__hits') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ hits, lastQuotes }));
      return;
    }
    if (req.url?.startsWith('/__scenario')) {
      if (req.method === 'DELETE') scenario = DEFAULT_SCENARIO;
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        scenario = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RateScenario;
      }
      res.writeHead(204).end();
      return;
    }
    hits++;
    const quotes = new URL(req.url ?? '/', 'http://fake').searchParams.get('quotes');
    lastQuotes = quotes ? quotes.split(',') : [];
    const { status = 200, delayMs = 0 } = scenario;
    let { body = null } = scenario;
    if (quotes && Array.isArray(body)) {
      body = body.filter((row) => lastQuotes.includes(String((row as { quote?: unknown }).quote)));
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (res.destroyed) return;
    // Like the real service, any page may read the answer: the phone apps ask from inside theirs.
    res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actualPort}/v2/rates?base=USD`,
    hits: () => hits,
    lastQuotes: () => lastQuotes,
    set: (s) => void (scenario = s),
    reset: () => void (scenario = DEFAULT_SCENARIO),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
