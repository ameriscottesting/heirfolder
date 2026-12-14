import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { createApi, type Api } from '../../src/core/api';
import type { KdfParams } from '../../src/core/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';
import { DriveError } from '../../src/core/drive';
import { ACCOUNT_FILE, PhoneGoogleAccount, type GoogleBridge } from '../../src/core/phone-google';
import { ProfileRegistry } from '../../src/core/profiles';
import { MemoryStorage } from '../../src/core/storage';
import { SyncEngine, SyncError } from '../../src/core/sync';
import { nodeCrypto } from '../../src/server/node-crypto';
import { startFakeGoogle, type FakeGoogle } from '../support/fake-google-server';

/**
 * The phone side of Drive sync: Android's sign-in (through a stand-in for the native plugin that
 * behaves like Google Identity Services), and adding a profile from Drive on the launch screen.
 */

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };

let google: FakeGoogle;
before(async () => (google = await startFakeGoogle()));
after(() => google.close());
beforeEach(() => google.reset());

/** Like Android: remembers whether the person allowed access; a silent call never asks. */
function androidBridge(): GoogleBridge & { allowed: boolean; refuse: boolean; calls: { interactive: boolean; clearToken?: string }[] } {
  const bridge = {
    allowed: false,
    refuse: false,
    calls: [] as { interactive: boolean; clearToken?: string }[],
    authorize: async (options: { interactive: boolean; clearToken?: string }) => {
      bridge.calls.push(options);
      if (!bridge.allowed && !options.interactive) throw Object.assign(new Error('Connect Google Drive again.'), { code: 'consent-required' });
      if (!bridge.allowed && bridge.refuse) throw Object.assign(new Error('Google Drive was not connected: access was not allowed.'), { code: 'consent-refused' });
      bridge.allowed = true;
      return { accessToken: google.issueAccessToken() };
    },
  };
  return bridge;
}

function phone() {
  const storage = new MemoryStorage();
  const bridge = androidBridge();
  const account = new PhoneGoogleAccount(storage, bridge, `${google.url}/revoke`);
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  const sync = new SyncEngine({
    storage, profiles, account,
    drive: { endpoints: { api: `${google.url}/drive/v3`, upload: `${google.url}/upload/drive/v3` } },
  });
  const api: Api = createApi({ profiles, today: () => '2026-12-01', sync });
  const call = (method: string, path: string, body: Record<string, unknown> = {}, session?: string) =>
    api({ method, path, session, body: async () => body });
  return { storage, bridge, account, profiles, sync, call };
}

/** The PC's demo vault, synced into Drive. */
async function pcVaultInDrive() {
  const storage = new MemoryStorage();
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  await profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
  return google.addVault('demo.kinfolio.json', (await storage.read('demo.kinfolio.json'))!, 'Demo');
}

describe('signing in on the phone', () => {
  test('connecting asks Android once, interactively, and remembers only that it happened', async () => {
    const p = phone();
    assert.equal(await p.account.connected(), false);
    await p.account.connect();
    assert.deepEqual(p.bridge.calls, [{ interactive: true }]);
    assert.equal(await p.account.connected(), true);
    const saved = (await p.storage.read(ACCOUNT_FILE))!;
    assert.deepEqual(Object.keys(JSON.parse(saved)), ['connectedAt']);
  });

  test('tokens are reused, and a refused one is cleared and replaced silently', async () => {
    const p = phone();
    await p.account.connect();
    const first = await p.account.token();
    assert.equal(await p.account.token(), first);
    const fresh = await p.account.token(true);
    assert.notEqual(fresh, first);
    assert.deepEqual(p.bridge.calls.at(-1), { interactive: false, clearToken: first });
  });

  test('refused on Google\'s screen: not connected, and it says why', async () => {
    const p = phone();
    p.bridge.refuse = true;
    await assert.rejects(p.account.connect(), (err: SyncError) => err.status === 409);
    assert.equal(await p.account.connected(), false);
    assert.match(p.account.lastError()!, /access was not allowed/);
  });

  test('permission taken back: the next token asks to connect again, without showing anything', async () => {
    const p = phone();
    await p.account.connect();
    p.bridge.allowed = false;
    await assert.rejects(p.account.token(true), (err: DriveError) => err.status === 401);
    assert.equal(p.bridge.calls.at(-1)!.interactive, false);
    assert.equal(await p.account.connected(), false);
    assert.match(p.account.lastError()!, /Connect Google Drive again/);
  });

  test('disconnect revokes the token with Google', async () => {
    const p = phone();
    await p.account.connect();
    await p.sync.connected();
    const token = await p.account.token();
    await p.account.disconnect();
    assert.equal(await p.account.connected(), false);
    const res = await fetch(`${google.url}/drive/v3/about`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 401, 'the token no longer works');
  });
});

describe('the launch screen on the phone', () => {
  test('lists the Drive vaults once connected, without anyone signed in', async () => {
    await pcVaultInDrive();
    const p = phone();
    const before = await p.call('GET', '/api/sync/drive');
    assert.deepEqual(before.body, { connected: false, vaults: [] });
    const connected = await p.call('POST', '/api/sync/connect');
    assert.equal(connected.status, 200);
    const { vaults } = connected.body as { vaults: { name: string }[] };
    assert.deepEqual(vaults.map((v) => v.name), ['Demo']);
  });

  test('adds a Drive vault with its passphrase, and it is synced from then on', async () => {
    const file = await pcVaultInDrive();
    const p = phone();
    await p.call('POST', '/api/sync/connect');
    const added = await p.call('POST', '/api/sync/drive/open', { fileId: file.id, name: 'Demo', passphrase: DEMO_PASSPHRASES.owner });
    assert.equal(added.status, 201);
    assert.equal((await p.sync.status('demo')).profile.state, 'synced');
    assert.equal((await p.sync.sync('demo')).state, 'synced');
    assert.equal(google.stats().uploads, 0, 'nothing to upload: it is the same vault');
    const listed = await p.call('GET', '/api/sync/drive');
    assert.deepEqual((listed.body as { vaults: unknown[] }).vaults, [], 'not offered again');
  });

  test('a wrong passphrase adds nothing', async () => {
    const file = await pcVaultInDrive();
    const p = phone();
    await p.call('POST', '/api/sync/connect');
    const res = await p.call('POST', '/api/sync/drive/open', { fileId: file.id, name: 'Demo', passphrase: 'wrong-passphrase' });
    assert.equal(res.status, 422);
    assert.deepEqual(await p.profiles.list(), []);
  });

  test('the desktop never offers this: listing needs a signed-in owner there', async () => {
    const storage = new MemoryStorage();
    const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
    const desktop = new SyncEngine({
      storage, profiles,
      account: { connected: async () => true, token: async () => 't', connectUrl: async () => 'https://example.test', disconnect: async () => undefined },
    });
    const api = createApi({ profiles, today: () => '2026-12-01', sync: desktop });
    assert.equal((await api({ method: 'GET', path: '/api/sync/drive', body: async () => ({}) })).status, 401);
    assert.equal((await api({ method: 'POST', path: '/api/sync/drive/open', body: async () => ({ fileId: 'x' }) })).status, 404);
  });

  test('with no Google sign-in at all, every sync address is 404, even signed out', async () => {
    const profiles = new ProfileRegistry(new MemoryStorage(), nodeCrypto, { kdf: FAST });
    const api = createApi({ profiles, today: () => '2026-12-01' });
    for (const [method, path] of [['GET', '/api/sync/drive'], ['GET', '/api/sync'], ['POST', '/api/sync/drive/open']]) {
      assert.equal((await api({ method, path, body: async () => ({}) })).status, 404, `${method} ${path}`);
    }
  });
});
