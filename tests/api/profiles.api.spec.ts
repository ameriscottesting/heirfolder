import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from '@playwright/test';
import { test, expect } from './api-fixtures';
import { buildContact, buildProfile } from '../data/factories';
import { BASE_URL, DEMO_PROFILE, NO_SESSION, PASSPHRASES, TEST_DATA_DIR } from '../support/constants';

/**
 * Profiles: a tile per person on the launch screen, each opening its own encrypted vault.
 *
 * Every test uses profiles with unique names, made by the `tempProfiles` fixture, which deletes
 * them (vault and all) after the test. The test data folder is also emptied at the start of
 * every run (see playwright.config.ts).
 */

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
  test('creates a profile with an empty vault that its owner can open @smoke', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
    expect(profile.id).toMatch(/^test-profile-[a-z0-9]{8}$/);
    expect(await (await anonymous.get('/api/profiles')).json()).toContainEqual({ id: profile.id, name: profile.name });

    const { ctx, res } = await signIn(profile.id, profile.ownerPassphrase);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ role: 'owner', ownerName: profile.name, profile: { id: profile.id, name: profile.name } });
    const vault = await (await ctx.get('/api/vault')).json();
    expect(vault).toMatchObject({ assets: [], contacts: [], documents: [], guideSteps: [] });
    // Totals in US dollars unless asked otherwise.
    expect(vault.settings.reportingCurrency).toBe('USD');
    await ctx.dispose();
  });

  test('a new profile can show totals in any currency, written its own way', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create({ ...buildProfile(), currency: 'EUR', numberStyle: 'comma' } as ReturnType<typeof buildProfile>);
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const vault = await (await ctx.get('/api/vault')).json();
    expect(vault.settings).toMatchObject({ reportingCurrency: 'EUR', numberStyle: 'comma' });
    await ctx.dispose();
  });

  test('the family passphrase opens the new profile read only', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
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
    ['an unknown currency', { currency: 'XYZ' }, 'currency'],
    ['a currency in lower case', { currency: 'eur' }, 'currency'],
    ['an unknown number style', { numberStyle: '1.234,56' }, 'numberStyle'],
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

  test('refuses a name that is already taken', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const res = await anonymous.post('/api/profiles', { data: buildProfile({ name: ` ${profile.name.toUpperCase()} ` }) });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.name).toBe('There is already a profile with this name');
  });

  test('a name that looks like a path stays inside the data folder', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create(buildProfile({ name: `../../etc/${Date.now()}` }));
    expect(profile.id).toMatch(/^etc-\d+$/);
  });

  test('needs a JSON body', async ({ anonymous }) => {
    const res = await anonymous.post('/api/profiles', { headers: { 'Content-Type': 'text/plain' }, data: 'name=x' });
    expect(res.status()).toBe(415);
  });

  test('the vault is encrypted on disk and the profile list holds no secrets', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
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
  test("one profile's passphrase never opens another profile", async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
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

  test("a session only sees its own profile's data", async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    expect((await ctx.get('/api/assets/asset-uk-flat')).status()).toBe(404);
    expect((await (await ctx.get('/api/summary')).json()).netWorthMinor).toBe(0);
    await ctx.dispose();
  });

  test('changes in one profile do not reach another', async ({ owner, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const contact = buildContact();
    const res = await ctx.post('/api/contacts', { data: contact });
    expect(res.status()).toBe(201);
    const demoContacts = (await (await owner.get('/api/contacts')).json()) as { name: string }[];
    expect(demoContacts.map((c) => c.name)).not.toContain(contact.name);
    await ctx.dispose();
  });

  test('a profile must be chosen once there is more than one', async ({ anonymous, tempProfiles }) => {
    await tempProfiles.create();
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

  test('signing in to another profile ends the previous session in that browser', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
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

test.describe('Renaming a profile', () => {
  test('the owner renames the profile they have open @smoke', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const newName = `Renamed ${profile.name}`;
    const res = await ctx.patch(`/api/profiles/${profile.id}`, { data: { name: `  ${newName}  ` } });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ id: profile.id, name: newName });

    expect(await (await anonymous.get('/api/profiles')).json()).toContainEqual({ id: profile.id, name: newName });
    // Same session, same id, same vault file: only the name on the tile changed.
    expect((await (await ctx.get('/api/session')).json()).profile).toEqual({ id: profile.id, name: newName });
    expect(existsSync(join(TEST_DATA_DIR, `${profile.id}.kinfolio.json`))).toBe(true);
    await ctx.dispose();
  });

  test('the same name rules apply as when creating one', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    for (const [name, message] of [
      ['', 'Enter a name for the profile'],
      ['x'.repeat(61), 'Keep the name to 60 characters or fewer'],
      ['DEMO', 'There is already a profile with this name'],
      [42, 'Enter a name for the profile'],
    ] as const) {
      const res = await ctx.patch(`/api/profiles/${profile.id}`, { data: { name } });
      expect(res.status(), String(name)).toBe(422);
      expect((await res.json()).fields).toEqual({ name: message });
    }
    await ctx.dispose();
  });

  test('family cannot rename, and nobody can rename a profile they have not opened', async ({ anonymous, owner, family, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx: familyOfProfile } = await signIn(profile.id, profile.familyPassphrase);
    const cases: [string, typeof anonymous, string, number][] = [
      ['signed out', anonymous, profile.id, 401],
      ['family of that profile', familyOfProfile, profile.id, 403],
      ['demo family', family, DEMO_PROFILE.id, 403],
      ["demo owner, someone else's profile", owner, profile.id, 403],
    ];
    for (const [who, ctx, id, status] of cases) {
      const res = await ctx.patch(`/api/profiles/${id}`, { data: { name: `Hijacked ${Date.now()}` } });
      expect(res.status(), who).toBe(status);
    }
    expect(await (await anonymous.get('/api/profiles')).json()).toContainEqual({ id: profile.id, name: profile.name });
    await familyOfProfile.dispose();
  });
});

test.describe('Deleting a profile', () => {
  test('needs the owner passphrase and the name, then removes the tile and the vault file @smoke', async ({ anonymous, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const res = await ctx.delete(`/api/profiles/${profile.id}`, {
      data: { ownerPassphrase: profile.ownerPassphrase, confirmName: profile.name.toLowerCase() },
    });
    expect(res.status(), await res.text()).toBe(204);
    expect(res.headers()['set-cookie']).toContain('Max-Age=0');

    const list = (await (await anonymous.get('/api/profiles')).json()) as { id: string }[];
    expect(list.map((p) => p.id)).not.toContain(profile.id);
    expect(existsSync(join(TEST_DATA_DIR, `${profile.id}.kinfolio.json`))).toBe(false);
    expect((await ctx.get('/api/vault')).status()).toBe(401);
    const again = await signIn(profile.id, profile.ownerPassphrase);
    expect(again.res.status()).toBe(404);
    await Promise.all([ctx.dispose(), again.ctx.dispose()]);
  });

  test("family's sessions end too", async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx: family } = await signIn(profile.id, profile.familyPassphrase);
    const { ctx: owner } = await signIn(profile.id, profile.ownerPassphrase);
    expect((await family.get('/api/vault')).status()).toBe(200);
    await owner.delete(`/api/profiles/${profile.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: profile.name } });
    expect((await family.get('/api/vault')).status()).toBe(401);
    await Promise.all([family.dispose(), owner.dispose()]);
  });

  const refused: [string, (p: { name: string; ownerPassphrase: string; familyPassphrase: string }) => Record<string, unknown>, Record<string, string>][] = [
    ['the family passphrase', (p) => ({ ownerPassphrase: p.familyPassphrase, confirmName: p.name }), { ownerPassphrase: 'Only the owner passphrase can delete a profile' }],
    ['a wrong passphrase', (p) => ({ ownerPassphrase: 'wrong-passphrase', confirmName: p.name }), { ownerPassphrase: 'That passphrase is not correct' }],
    ['the demo owner passphrase', (p) => ({ ownerPassphrase: PASSPHRASES.owner, confirmName: p.name }), { ownerPassphrase: 'That passphrase is not correct' }],
    ['the wrong name', (p) => ({ ownerPassphrase: p.ownerPassphrase, confirmName: 'Demo' }), { confirmName: '' }],
    ['no body fields', () => ({}), { confirmName: '', ownerPassphrase: 'Enter your passphrase' }],
  ];
  for (const [label, body, fields] of refused) {
    test(`is refused with ${label}, and nothing is deleted`, async ({ anonymous, tempProfiles }) => {
      const profile = await tempProfiles.create();
      const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
      const res = await ctx.delete(`/api/profiles/${profile.id}`, { data: body(profile) });
      expect(res.status()).toBe(422);
      const errors = (await res.json()).fields as Record<string, string>;
      expect(Object.keys(errors).sort()).toEqual(Object.keys(fields).sort());
      for (const [field, message] of Object.entries(fields)) {
        expect(errors[field]).toBe(message || `Type ${profile.name} to confirm`);
      }
      expect(existsSync(join(TEST_DATA_DIR, `${profile.id}.kinfolio.json`))).toBe(true);
      expect(await (await anonymous.get('/api/profiles')).json()).toContainEqual({ id: profile.id, name: profile.name });
      expect((await ctx.get('/api/vault')).status(), 'the session carries on').toBe(200);
      await ctx.dispose();
    });
  }

  test("family, signed-out users and other profiles' owners can't delete", async ({ anonymous, owner, tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx: familyOfProfile } = await signIn(profile.id, profile.familyPassphrase);
    const body = { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: profile.name } };
    expect((await anonymous.delete(`/api/profiles/${profile.id}`, body)).status()).toBe(401);
    expect((await familyOfProfile.delete(`/api/profiles/${profile.id}`, body)).status()).toBe(403);
    // Even with the right passphrase, a session on another profile can't delete this one.
    expect((await owner.delete(`/api/profiles/${profile.id}`, body)).status()).toBe(403);
    expect(existsSync(join(TEST_DATA_DIR, `${profile.id}.kinfolio.json`))).toBe(true);
    await familyOfProfile.dispose();
  });
});

test.describe('Opening a vault file made elsewhere', () => {
  /** A copy of a temp profile's vault file, as if carried over from another computer. */
  const copyOf = (id: string) => readFileSync(join(TEST_DATA_DIR, `${id}.kinfolio.json`), 'utf8');

  test('adds the vault as a new profile that opens with its passphrases @smoke', async ({ anonymous, tempProfiles }) => {
    const original = await tempProfiles.create();
    const name = `Copied ${original.name}`;
    const res = await anonymous.post('/api/profiles/import', {
      data: { name, passphrase: original.familyPassphrase, vault: copyOf(original.id) },
    });
    expect(res.status(), await res.text()).toBe(201);
    const added = (await res.json()) as { id: string; name: string };
    expect(added).toEqual({ id: expect.stringMatching(/^copied-test-profile-/), name });
    tempProfiles.track({ ...original, ...added });

    const { ctx, res: session } = await signIn(added.id, original.ownerPassphrase);
    expect(await session.json()).toMatchObject({ role: 'owner', ownerName: original.name, profile: added });
    await ctx.dispose();
  });

  test('the copy is independent: changing it leaves the original alone', async ({ anonymous, tempProfiles }) => {
    const original = await tempProfiles.create();
    const res = await anonymous.post('/api/profiles/import', {
      data: { name: `Copy ${original.name}`, passphrase: original.ownerPassphrase, vault: copyOf(original.id) },
    });
    const added = (await res.json()) as { id: string; name: string };
    tempProfiles.track({ ...original, ...added });

    const copy = await signIn(added.id, original.ownerPassphrase);
    expect((await copy.ctx.post('/api/contacts', { data: buildContact() })).status()).toBe(201);
    const first = await signIn(original.id, original.ownerPassphrase);
    expect(await (await first.ctx.get('/api/contacts')).json()).toEqual([]);
    await copy.ctx.dispose();
    await first.ctx.dispose();
  });

  const refusals: [string, (vault: string) => Record<string, unknown>, Record<string, RegExp>][] = [
    ['a passphrase that does not open it', (vault) => ({ name: `X ${Date.now()}`, passphrase: 'not-the-passphrase', vault }), { passphrase: /does not open this vault/ }],
    ['a file that is not a vault', () => ({ name: `X ${Date.now()}`, passphrase: PASSPHRASES.owner, vault: '{"hello":"world"}' }), { vault: /not an HeirFolder vault/ }],
    ['a name already in use', (vault) => ({ name: DEMO_PROFILE.name, passphrase: PASSPHRASES.owner, vault }), { name: /already a profile/ }],
    ['nothing at all', () => ({}), { name: /Enter a name/, passphrase: /Enter a passphrase/, vault: /Choose a vault file/ }],
  ];
  for (const [label, body, fields] of refusals) {
    test(`is refused with ${label}, and no profile is added`, async ({ anonymous }) => {
      const data = body(copyOf(DEMO_PROFILE.id));
      const res = await anonymous.post('/api/profiles/import', { data });
      expect(res.status()).toBe(422);
      const { fields: got } = (await res.json()) as { fields: Record<string, string> };
      expect(Object.keys(got).sort()).toEqual(Object.keys(fields).sort());
      for (const [field, message] of Object.entries(fields)) expect(got[field]).toMatch(message);
      const names = ((await (await anonymous.get('/api/profiles')).json()) as { name: string }[]).map((p) => p.name);
      expect(names.filter((n) => n === data.name)).toHaveLength(data.name === DEMO_PROFILE.name ? 1 : 0);
    });
  }
});
