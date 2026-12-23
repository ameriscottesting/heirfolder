import { createServer, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Sits between the browser and HeirFolder, and can hold on to one answer as if it had got stuck.
 * Playwright's own page.route() can't stand in for it: routing turns the browser's cache off, and
 * how the cache treats a stuck request is what's being tested.
 */
export interface HoldingProxy {
  url: string;
  /** Hold the next answer for this path until the proxy closes. Resolves once one is held. */
  holdNext: (path: string) => Promise<void>;
  close: () => Promise<void>;
}

export async function startHoldingProxy(target: string): Promise<HoldingProxy> {
  let waiting: { path: string; held: () => void } | null = null;
  const stuck: ServerResponse[] = [];
  const { port } = new URL(target);
  const server = createServer((req, res) => {
    if (waiting && req.url === waiting.path) {
      stuck.push(res);
      waiting.held();
      waiting = null;
      return;
    }
    const upstream = request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    holdNext: (path) => new Promise((held) => (waiting = { path, held })),
    close: () => {
      for (const res of stuck) res.destroy();
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      return closed;
    },
  };
}
