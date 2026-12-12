import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * An offline stand-in for the exchange rate service (Frankfurter v2's /v2/rates), so no test
 * ever depends on the internet or on today's real rates.
 *
 * Tests choose what it answers by sending a scenario to its control endpoint:
 *   PUT    /__scenario  { "status": 200, "body": [...], "delayMs": 0 }   (body may also be a raw string)
 *   DELETE /__scenario  back to the default
 *   GET    /__hits      { "hits": n }, how many rate requests it has served
 * Anything else returns the current scenario.
 */
export interface RateScenario {
  status?: number;
  /** JSON to send, or a string to send as-is (to test responses that aren't JSON). */
  body?: unknown;
  /** Wait this long before answering, to test timeouts. */
  delayMs?: number;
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
  set: (scenario: RateScenario) => void;
  reset: () => void;
  close: () => Promise<void>;
}

export async function startFakeRatesServer(port = 0): Promise<FakeRatesServer> {
  let scenario: RateScenario = DEFAULT_SCENARIO;
  let hits = 0;
  const server: Server = createServer(async (req, res) => {
    if (req.url === '/__hits') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ hits }));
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
    const { status = 200, body = null, delayMs = 0 } = scenario;
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const actualPort = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actualPort}/v2/rates?base=USD&quotes=GBP,COP`,
    hits: () => hits,
    set: (s) => void (scenario = s),
    reset: () => void (scenario = DEFAULT_SCENARIO),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
