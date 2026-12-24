import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { DRIVE_SCOPE, DriveError } from '../../src/core/drive';
import { MemoryStorage } from '../../src/core/storage';
import { SyncError } from '../../src/core/sync';
import { CALLBACK_PATH, GoogleAuth, loadGoogleClient, parseGoogleClient, TOKEN_FILE } from '../../src/server/google-auth';
import { startServer } from '../../src/server/start';
import { startFakeGoogle, type FakeGoogle } from '../support/fake-google-server';

/** Signing in to Google from the desktop app (loopback redirect + PKCE), against the fake Google. */

const CLIENT_ID = '1234-test.apps.googleusercontent.com';
const APP = 'http://localhost:4310';

let google: FakeGoogle;
before(async () => (google = await startFakeGoogle()));
after(() => google.close());
beforeEach(() => google.reset());

function auth(storage = new MemoryStorage(), client: { clientId: string; clientSecret?: string } | null = { clientId: CLIENT_ID, clientSecret: 'not-really-secret' }) {
  return {
    storage,
    auth: new GoogleAuth({
      storage,
      client,
      endpoints: { auth: `${google.url}/o/oauth2/v2/auth`, token: `${google.url}/token`, revoke: `${google.url}/revoke` },
    }),
  };
}

/** Open Google's page (the fake approves at once) and return where it sends the browser back. */
async function consent(url: string): Promise<URL> {
  const res = await fetch(url, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!);
}

async function connect(a: GoogleAuth) {
  const back = await consent(await a.connectUrl(APP));
  return a.handleCallback(back.searchParams);
}

describe('the Google client file', () => {
  test('reads Google\'s "Desktop app" download', () => {
    const text = JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: 'abc', redirect_uris: ['http://localhost'] } });
    assert.deepEqual(parseGoogleClient(text), { clientId: CLIENT_ID, clientSecret: 'abc' });
  });

  test('works without a client secret', () => {
    assert.deepEqual(parseGoogleClient(JSON.stringify({ client_id: CLIENT_ID })), { clientId: CLIENT_ID, clientSecret: undefined });
  });

  test('explains a "Web application" client is the wrong kind', () => {
    assert.match(parseGoogleClient(JSON.stringify({ web: { client_id: CLIENT_ID } })) as string, /Desktop app/);
  });

  test('refuses a file that isn\'t one', () => {
    assert.match(parseGoogleClient('not json') as string, /isn't valid JSON/);
    assert.match(parseGoogleClient('{"installed":{}}') as string, /no client_id/);
  });

  test('settings win over the file; no file and no settings means not set up', async () => {
    const storage = new MemoryStorage();
    assert.equal(await loadGoogleClient(storage, {}), null);
    await storage.write('google-client.json', JSON.stringify({ installed: { client_id: CLIENT_ID } }));
    assert.equal((await loadGoogleClient(storage, {}))?.clientId, CLIENT_ID);
    assert.equal((await loadGoogleClient(storage, { KINFOLIO_GOOGLE_CLIENT_ID: 'env.apps.googleusercontent.com' }))?.clientId, 'env.apps.googleusercontent.com');
    await storage.write('google-client.json', '{');
    await assert.rejects(loadGoogleClient(storage, {}), /isn't valid JSON/);
  });
});

describe('the Google client built in to the app', () => {
  const builtIn = { clientId: 'built-in.apps.googleusercontent.com', clientSecret: 'abc' };

  test('is used when the person has set nothing up', async () => {
    assert.deepEqual(await loadGoogleClient(new MemoryStorage(), {}, builtIn), builtIn);
  });

  test('gives way to their own client file and settings', async () => {
    const storage = new MemoryStorage();
    await storage.write('google-client.json', JSON.stringify({ installed: { client_id: CLIENT_ID } }));
    assert.equal((await loadGoogleClient(storage, {}, builtIn))?.clientId, CLIENT_ID);
    assert.equal((await loadGoogleClient(storage, { KINFOLIO_GOOGLE_CLIENT_ID: 'env.apps.googleusercontent.com' }, builtIn))?.clientId, 'env.apps.googleusercontent.com');
  });
});

describe('the sign-in link', () => {
  test('asks only for drive.file, with PKCE, coming back to 127.0.0.1 on HeirFolder\'s port', async () => {
    const url = new URL(await auth().auth.connectUrl(APP));
    const p = url.searchParams;
    assert.equal(p.get('scope'), DRIVE_SCOPE);
    assert.equal(p.get('code_challenge_method'), 'S256');
    assert.match(p.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(p.get('redirect_uri'), `http://127.0.0.1:4310${CALLBACK_PATH}`);
    assert.equal(p.get('client_id'), CLIENT_ID);
    assert.equal(p.get('access_type'), 'offline');
    assert.match(p.get('state')!, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(p.get('client_secret'), null, 'the secret never goes in a URL');
  });

  test('every link has its own state and challenge', async () => {
    const { auth: a } = auth();
    const one = new URL(await a.connectUrl(APP)).searchParams;
    const two = new URL(await a.connectUrl(APP)).searchParams;
    assert.notEqual(one.get('state'), two.get('state'));
    assert.notEqual(one.get('code_challenge'), two.get('code_challenge'));
  });

  test('without a client, explains how to set one up', async () => {
    await assert.rejects(auth(undefined, null).auth.connectUrl(APP), (err: SyncError) => err.status === 409 && /GOOGLE-SETUP/.test(err.message));
  });
});

describe('coming back from Google', () => {
  test('saves the refresh token and is connected', async () => {
    const { auth: a, storage } = auth();
    assert.equal(await a.connected(), false);
    assert.deepEqual(await connect(a), { returnTo: APP, ok: true });
    assert.equal(await a.connected(), true);
    const saved = JSON.parse((await storage.read(TOKEN_FILE))!) as Record<string, string>;
    assert.match(saved.refresh_token, /^1\/\/fake-/);
    assert.equal(Object.keys(saved).includes('access_token'), false, 'short-lived tokens stay in memory');
    assert.match(await a.token(), /^ya29\./);
  });

  test('a state HeirFolder didn\'t make is ignored', async () => {
    const { auth: a } = auth();
    assert.equal(await a.handleCallback(new URLSearchParams({ state: 'made-up', code: 'x' })), null);
  });

  test('a state works once only', async () => {
    const { auth: a } = auth();
    const back = await consent(await a.connectUrl(APP));
    assert.equal((await a.handleCallback(back.searchParams))?.ok, true);
    assert.equal(await a.handleCallback(back.searchParams), null);
  });

  test('a stale sign-in link (over 10 minutes) is refused', async () => {
    let now = Date.parse('2026-12-01T10:00:00Z');
    const storage = new MemoryStorage();
    const a = new GoogleAuth({ storage, client: { clientId: CLIENT_ID }, endpoints: { auth: `${google.url}/o/oauth2/v2/auth`, token: `${google.url}/token`, revoke: `${google.url}/revoke` }, now: () => now });
    const back = await consent(await a.connectUrl(APP));
    now += 11 * 60_000;
    assert.equal(await a.handleCallback(back.searchParams), null);
  });

  test('the code is useless without this sign-in\'s PKCE verifier', async () => {
    const first = auth();
    const second = auth();
    const back = await consent(await first.auth.connectUrl(APP));
    // The second HeirFolder starts its own sign-in, then someone feeds it the first one's code.
    const secondState = new URL(await second.auth.connectUrl(APP)).searchParams.get('state')!;
    const result = await second.auth.handleCallback(new URLSearchParams({ state: secondState, code: back.searchParams.get('code')!, scope: DRIVE_SCOPE }));
    assert.equal(result?.ok, false);
    assert.match(second.auth.lastError()!, /PKCE/);
  });

  test('"Cancel" on Google\'s page: not connected, and it says why', async () => {
    const { auth: a } = auth();
    google.set({ deny: true });
    assert.deepEqual(await connect(a), { returnTo: APP, ok: false });
    assert.equal(await a.connected(), false);
    assert.match(a.lastError()!, /access was not allowed/);
  });

  test('Drive permission unticked: not connected', async () => {
    const { auth: a } = auth();
    google.set({ grantedScope: 'openid' });
    assert.equal((await connect(a))?.ok, false);
    assert.match(a.lastError()!, /tick the box/);
  });

  test('Google unreachable while swapping the code', async () => {
    const { auth: a } = auth();
    const back = await consent(await a.connectUrl(APP));
    google.fail(0, 1, '/token');
    assert.equal((await a.handleCallback(back.searchParams))?.ok, false);
    assert.match(a.lastError()!, /Couldn't reach Google/);
  });
});

describe('access tokens', () => {
  test('are reused until asked for a fresh one', async () => {
    const { auth: a } = auth();
    await connect(a);
    const first = await a.token();
    assert.equal(await a.token(), first);
    const refreshes = google.stats().tokenRefreshes;
    const fresh = await a.token(true);
    assert.notEqual(fresh, first);
    assert.equal(google.stats().tokenRefreshes, refreshes + 1);
  });

  test('a new HeirFolder session renews from the saved refresh token', async () => {
    const { auth: a, storage } = auth();
    await connect(a);
    const restarted = auth(storage).auth;
    assert.match(await restarted.token(), /^ya29\./);
  });

  test('a revoked sign-in: the token file is removed and it says to connect again', async () => {
    const { auth: a } = auth();
    await connect(a);
    google.revokeAll();
    await assert.rejects(a.token(true), (err: DriveError) => err.status === 401);
    assert.equal(await a.connected(), false);
    assert.match(a.lastError()!, /expired/);
  });

  test('Google down while renewing is temporary, and the sign-in is kept', async () => {
    const { auth: a } = auth();
    await connect(a);
    google.fail(503, 1, '/token');
    await assert.rejects(a.token(true), (err: DriveError) => err.temporary);
    assert.equal(await a.connected(), true);
  });
});

describe('disconnecting', () => {
  test('revokes the token with Google and deletes it here', async () => {
    const { auth: a, storage } = auth();
    await connect(a);
    const { refresh_token } = JSON.parse((await storage.read(TOKEN_FILE))!) as { refresh_token: string };
    await a.disconnect();
    assert.equal(await a.connected(), false);
    const res = await fetch(`${google.url}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token, client_id: CLIENT_ID }).toString(),
    });
    assert.equal(res.status, 400, 'Google no longer accepts it');
  });

  test('still disconnects here when Google can\'t be reached', async () => {
    const { auth: a } = auth();
    await connect(a);
    google.fail(0, 1, '/revoke');
    await a.disconnect();
    assert.equal(await a.connected(), false);
  });
});

describe('where the browser goes after signing in', () => {
  for (const [name, port, back, expected] of [
    ['back to HeirFolder’s page', 4389, undefined, 'http://localhost:4389/#/settings'],
    ['to the Mac app, which signs in outside its window', 4390, 'heirfolder://return', 'heirfolder://return/#/settings'],
  ] as const) {
    test(name, async () => {
      const { server } = await startServer({
        port,
        dataDir: mkdtempSync(join(tmpdir(), 'heirfolder-return-')),
        publicDir: 'public',
        env: { KINFOLIO_GOOGLE_BASE_URL: google.url, KINFOLIO_GOOGLE_CLIENT_ID: CLIENT_ID, KINFOLIO_RATES_URL: 'off', KINFOLIO_SIGN_IN_RETURN: back },
      });
      try {
        let cookie = '';
        const post = async (path: string, body: object) => {
          const res = await fetch(`http://localhost:${port}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });
          assert.ok(res.ok, `${path}: ${res.status}`);
          cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
          return res.json();
        };
        const passphrase = 'owner-passphrase-one';
        const { id } = await post('profiles', { name: 'Sam', ownerPassphrase: passphrase, familyPassphrase: 'family-passphrase-two', currency: 'USD', numberStyle: 'dot' });
        await post('session', { profileId: id, passphrase });
        const { url } = await post('sync/connect', {});
        const res = await fetch(await consent(url), { redirect: 'manual' });
        assert.equal(res.headers.get('location'), expected);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });
  }
});
