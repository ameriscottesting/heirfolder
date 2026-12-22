import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createApi, type Api, type ApiRequest } from '../../src/core/api';
import type { KdfParams } from '../../src/core/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';
import { ProfileRegistry } from '../../src/core/profiles';
import { MemoryStorage } from '../../src/core/storage';
import { nodeCrypto } from '../../src/server/node-crypto';
import { buildAsset } from '../data/factories';

/**
 * The API core with no web server and no disk: requests are plain objects and the files live in
 * memory. This is how a phone build will run HeirFolder, so these tests pin down that the core
 * behaves on its own exactly as it does behind the desktop server.
 */

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const TODAY = '2026-12-01';

async function setUp(): Promise<{ api: Api; storage: MemoryStorage }> {
  const storage = new MemoryStorage();
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  await profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
  let next = 0;
  return { api: createApi({ profiles, today: () => TODAY, newId: () => `id-${++next}` }), storage };
}

const call = (api: Api, method: string, path: string, session?: string, body?: Record<string, unknown>) =>
  api({ method, path, session, body: async () => body ?? {} } satisfies ApiRequest);

async function signIn(api: Api, passphrase: string): Promise<string> {
  const res = await call(api, 'POST', '/api/session', undefined, { passphrase, profileId: 'demo' });
  assert.equal(res.status, 200);
  assert.equal(typeof res.session, 'string');
  return res.session as string;
}

const asset = buildAsset({ name: 'Rainy day account', valuedOn: '2026-11-01', lastReviewedOn: '2026-11-01' }) as unknown as Record<string, unknown>;

describe('API core without a server', () => {
  test('lists profiles before anyone signs in', async () => {
    const { api } = await setUp();
    const res = await call(api, 'GET', '/api/profiles');
    assert.deepEqual(res, { status: 200, body: [{ id: 'demo', name: 'Demo' }] });
  });

  test('signing in hands back a session token and the role', async () => {
    const { api } = await setUp();
    const res = await call(api, 'POST', '/api/session', undefined, { passphrase: DEMO_PASSPHRASES.owner, profileId: 'demo' });
    assert.equal(res.status, 200);
    assert.match(String(res.session), /^[\w-]{43}$/);
    assert.deepEqual((res.body as { role: string; today: string }).role, 'owner');
    assert.equal((res.body as { today: string }).today, TODAY);
  });

  test('a wrong passphrase is a 401 with no session', async () => {
    const { api } = await setUp();
    const res = await call(api, 'POST', '/api/session', undefined, { passphrase: 'not-the-passphrase', profileId: 'demo' });
    assert.equal(res.status, 401);
    assert.equal(res.session, undefined);
  });

  test('protected routes need a session', async () => {
    const { api } = await setUp();
    assert.equal((await call(api, 'GET', '/api/vault')).status, 401);
    assert.equal((await call(api, 'GET', '/api/vault', 'made-up-token')).status, 401);
  });

  test('the family role can read but not write', async () => {
    const { api } = await setUp();
    const family = await signIn(api, DEMO_PASSPHRASES.nextOfKin);
    assert.equal((await call(api, 'GET', '/api/summary', family)).status, 200);
    const res = await call(api, 'POST', '/api/assets', family, asset);
    assert.equal(res.status, 403);
  });

  test("an unauthorised caller's body is never read", async () => {
    const { api } = await setUp();
    let read = false;
    const res = await api({ method: 'POST', path: '/api/assets', body: async () => ((read = true), asset) });
    assert.equal(res.status, 401);
    assert.equal(read, false);
  });

  test('an owner edit is saved encrypted and is there after a restart', async () => {
    const { api, storage } = await setUp();
    const owner = await signIn(api, DEMO_PASSPHRASES.owner);
    const created = await call(api, 'POST', '/api/assets', owner, asset);
    assert.equal(created.status, 201);
    assert.equal((created.body as { id: string }).id, 'id-1');
    assert.ok(!storage.files.get('demo.kinfolio.json')?.includes('Rainy day'), 'no plaintext in storage');

    // A fresh registry and API over the same storage: like reopening the app.
    const reopened = createApi({ profiles: new ProfileRegistry(storage, nodeCrypto, { kdf: FAST }), today: () => TODAY });
    const family = await signIn(reopened, DEMO_PASSPHRASES.nextOfKin);
    const res = await call(reopened, 'GET', '/api/assets/id-1', family);
    assert.equal((res.body as { name: string }).name, 'Rainy day account');
  });

  test('validation errors come back as 422 with field messages', async () => {
    const { api } = await setUp();
    const owner = await signIn(api, DEMO_PASSPHRASES.owner);
    const res = await call(api, 'POST', '/api/assets', owner, { ...asset, name: '' });
    assert.equal(res.status, 422);
    assert.ok((res.body as { fields: Record<string, string> }).fields.name);
  });

  test('signing out ends the session and tells the caller to forget it', async () => {
    const { api } = await setUp();
    const owner = await signIn(api, DEMO_PASSPHRASES.owner);
    const res = await call(api, 'DELETE', '/api/session', owner);
    assert.deepEqual(res, { status: 204, session: null });
    assert.equal((await call(api, 'GET', '/api/vault', owner)).status, 401);
  });

  test('a CSV template is a file, not JSON', async () => {
    const { api } = await setUp();
    const owner = await signIn(api, DEMO_PASSPHRASES.owner);
    const res = await call(api, 'GET', '/api/import/assets/template', owner);
    assert.equal(res.status, 200);
    assert.match(res.file?.contentType ?? '', /text\/csv/);
    assert.ok(res.file?.text.startsWith('﻿'));
  });

  test('unknown routes are 404', async () => {
    const { api } = await setUp();
    assert.equal((await call(api, 'GET', '/api/nothing-here')).status, 404);
  });
});
