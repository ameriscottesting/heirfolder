import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request, type APIRequestContext } from '@playwright/test';
import { test, expect } from './api-fixtures';
import { buildContact, buildProfile } from '../data/factories';
import { BASE_URL, DEMO_PROFILE, NO_SESSION, PASSPHRASES, TEST_DATA_DIR } from '../support/constants';

/**
 * Profiles: a tile per person on the launch screen, each opening its own encrypted vault.
 *
 * Profiles can't be deleted through the API (on purpose: it would delete a vault), so these tests
 * keep out of each other's way with unique names instead, and the test data folder is emptied at
 * the start of every run (see playwright.config.ts).
 */

async function createProfile(api: APIRequestContext, input = buildProfile()) {
  const res = await api.post('/api/profiles', { data: input });
  expect(res.status(), await res.text()).toBe(201);
  return { ...input, ...((await res.json()) as { id: string; name: string }) };
}

async function signIn(profileId: string, passphrase: string) {
  const ctx = await request.newContext({ baseURL: BASE_URL, storageState: NO_SESSION });
  const res = await ctx.post('/api/session', { data: { profileId, passphrase } });
  return { ctx, res };
}

test.describe('Listing profiles', () => {
  test('anyone can list profiles, which shows names and nothing else @smoke', async ({ anonymous }) => {
    const res = await anonymous.get('/api/profiles');
    expect(res.status()).toBe(200);
    const profiles = (await res.json()) as Record<string, unknown>[];
    expect(profiles[0]).toEqual(DEMO_PROFILE);
    for (const p of profiles) expect(Object.keys(p).sort()).toEqual(['id', 'name']);
  });
});

test.describe('Creating a profile', () => {
  test('creates a profile with an empty vault that its owner can open @smoke', async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    expect(profile.id).toMatch(/^test-profile-[a-z0-9]{8}$/);
    expect(await (await anonymous.get('/api/profiles')).json()).toContainEqual({ id: profile.id, name: profile.name });

    const { ctx, res } = await signIn(profile.id, profile.ownerPassphrase);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ role: 'owner', ownerName: profile.name, profile: { id: profile.id, name: profile.name } });
    const vault = await (await ctx.get('/api/vault')).json();
    expect(vault).toMatchObject({ assets: [], contacts: [], documents: [], guideSteps: [] });
    await ctx.dispose();
  });

  test('the family passphrase opens the new profile read only', async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    const { ctx, res } = await signIn(profile.id, profile.familyPassphrase);
    expect(await res.json()).toMatchObject({ role: 'nextOfKin' });
    expect((await ctx.put('/api/settings', { data: { ownerName: 'Changed' } })).status()).toBe(403);
    await ctx.dispose();
  });

  const invalid: [string, Record<string, unknown>, string][] = [
    ['an empty name', { name: '' }, 'name'],
    ['a name that is only spaces', { name: '   ' }, 'name'],
    ['a 61-character name', { name: 'x'.repeat(61) }, 'name'],
    ['a name with a control character', { name: 'Tab\there' }, 'name'],
    ['the demo name in another case', { name: 'demo' }, 'name'],
    ['an 11-character owner passphrase', { ownerPassphrase: 'a'.repeat(11) }, 'ownerPassphrase'],
    ['a missing family passphrase', { familyPassphrase: undefined }, 'familyPassphrase'],
    ['the same passphrase for both', { familyPassphrase: 'same-passphrase-twice', ownerPassphrase: 'same-passphrase-twice' }, 'familyPassphrase'],
    ['a passphrase that is a number', { ownerPassphrase: 1234567890123 }, 'ownerPassphrase'],
  ];
  for (const [label, override, field] of invalid) {
    test(`refuses ${label}`, async ({ anonymous }) => {
      const res = await anonymous.post('/api/profiles', { data: { ...buildProfile(), ...override } });
      expect(res.status()).toBe(422);
      const body = await res.json();
      expect(body.error).toBe('Some fields need attention');
      expect(Object.keys(body.fields)).toContain(field);
    });
  }

  test('refuses a name that is already taken', async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    const res = await anonymous.post('/api/profiles', { data: buildProfile({ name: ` ${profile.name.toUpperCase()} ` }) });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.name).toBe('There is already a profile with this name');
  });

  test('a name that looks like a path stays inside the data folder', async ({ anonymous }) => {
    const profile = await createProfile(anonymous, buildProfile({ name: `../../etc/${Date.now()}` }));
    expect(profile.id).toMatch(/^etc-\d+$/);
  });

  test('needs a JSON body', async ({ anonymous }) => {
    const res = await anonymous.post('/api/profiles', { headers: { 'Content-Type': 'text/plain' }, data: 'name=x' });
    expect(res.status()).toBe(415);
  });

  test('the vault is encrypted on disk and the profile list holds no secrets', async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    const vault = readFileSync(join(TEST_DATA_DIR, `${profile.id}.kinfolio.json`), 'utf8');
    expect(JSON.parse(vault)).toMatchObject({ format: 'kinfolio-vault', keySlots: expect.any(Array) });
    expect(vault).not.toContain(profile.name);
    expect(vault).not.toContain(profile.ownerPassphrase);
    const registry = readFileSync(join(TEST_DATA_DIR, 'profiles.json'), 'utf8');
    expect(registry).toContain(profile.name);
    expect(registry).not.toContain(profile.ownerPassphrase);
    expect(registry).not.toContain(profile.familyPassphrase);
  });
});

test.describe('Signing in to a profile', () => {
  test("one profile's passphrase never opens another profile", async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    for (const [profileId, passphrase] of [
      [profile.id, PASSPHRASES.owner],
      [profile.id, PASSPHRASES.family],
      [DEMO_PROFILE.id, profile.ownerPassphrase],
      [DEMO_PROFILE.id, profile.familyPassphrase],
    ]) {
      const { ctx, res } = await signIn(profileId, passphrase);
      expect(res.status(), `${profileId} / ${passphrase}`).toBe(401);
      expect(res.headers()['set-cookie']).toBeUndefined();
      await ctx.dispose();
    }
  });

  test("a session only sees its own profile's data", async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    expect((await ctx.get('/api/assets/asset-uk-flat')).status()).toBe(404);
    expect((await (await ctx.get('/api/summary')).json()).netWorthMinor).toBe(0);
    await ctx.dispose();
  });

  test('changes in one profile do not reach another', async ({ anonymous, owner }) => {
    const profile = await createProfile(anonymous);
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const contact = buildContact();
    const res = await ctx.post('/api/contacts', { data: contact });
    expect(res.status()).toBe(201);
    const demoContacts = (await (await owner.get('/api/contacts')).json()) as { name: string }[];
    expect(demoContacts.map((c) => c.name)).not.toContain(contact.name);
    await ctx.dispose();
  });

  test('a profile must be chosen once there is more than one', async ({ anonymous }) => {
    await createProfile(anonymous);
    const res = await anonymous.post('/api/session', { data: { passphrase: PASSPHRASES.family } });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'Choose a profile' });
  });

  for (const profileId of ['no-such-profile', '../data', 'demo/../demo', '__proto__', 'constructor']) {
    test(`an unknown profile "${profileId}" is not found`, async ({ anonymous }) => {
      const res = await anonymous.post('/api/session', { data: { profileId, passphrase: PASSPHRASES.owner } });
      expect(res.status()).toBe(404);
      expect(await res.json()).toEqual({ error: 'That profile does not exist' });
    });
  }

  test('signing in to another profile ends the previous session in that browser', async ({ anonymous }) => {
    const profile = await createProfile(anonymous);
    const ctx = await request.newContext({ baseURL: BASE_URL, storageState: NO_SESSION });
    await ctx.post('/api/session', { data: { profileId: DEMO_PROFILE.id, passphrase: PASSPHRASES.family } });
    const demoCookie = (await ctx.storageState()).cookies.find((c) => c.name === 'kinfolio_session')!.value;

    await ctx.post('/api/session', { data: { profileId: profile.id, passphrase: profile.familyPassphrase } });
    expect((await (await ctx.get('/api/session')).json()).profile).toEqual({ id: profile.id, name: profile.name });

    const stale = await request.newContext({ baseURL: BASE_URL, storageState: NO_SESSION, extraHTTPHeaders: { Cookie: `kinfolio_session=${demoCookie}` } });
    expect((await stale.get('/api/vault')).status()).toBe(401);
    await Promise.all([ctx.dispose(), stale.dispose()]);
  });
});

test.describe('Only on this computer', () => {
  for (const host of ['evil.example', 'kinfolio.attacker.test:4399', '192.168.1.20']) {
    test(`a request addressed to ${host} is refused`, async ({ anonymous }) => {
      const res = await anonymous.get('/api/profiles', { headers: { Host: host } });
      expect(res.status()).toBe(421);
    });
  }

  test('127.0.0.1 is accepted as well as localhost', async ({ anonymous }) => {
    const res = await anonymous.get('/api/health', { headers: { Host: '127.0.0.1:4399' } });
    expect(res.status()).toBe(200);
  });
});
