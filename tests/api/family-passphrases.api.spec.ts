import { request } from '@playwright/test';
import { test, expect } from './api-fixtures';
import { BASE_URL, NO_SESSION } from '../support/constants';

/**
 * Family passphrases: one per person, managed by the owner in Settings. Every test works on its
 * own temporary profile, because removing a passphrase re-locks the vault with a new key.
 */

async function signIn(profileId: string, passphrase: string) {
  const ctx = await request.newContext({ baseURL: BASE_URL, storageState: NO_SESSION });
  const res = await ctx.post('/api/session', { data: { profileId, passphrase } });
  return { ctx, res };
}

const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };

test.describe('Family passphrases', () => {
  test('a new profile has one, called Family @smoke', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const res = await ctx.get('/api/family-passphrases');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({
      passphrases: [{ id: 'family', name: 'Family', addedAt: expect.any(String), confirmed: true, sharedWith: null }],
      max: 8,
    });
    await ctx.dispose();
  });

  test('the owner adds one for a person, and it opens the read-only view', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const res = await ctx.post('/api/family-passphrases', { data: maria });
    expect(res.status()).toBe(201);
    expect(await res.json()).toMatchObject({ name: 'Maria', confirmed: true });

    const { ctx: marias, res: session } = await signIn(profile.id, maria.passphrase);
    expect(session.status()).toBe(200);
    expect(await session.json()).toMatchObject({ role: 'nextOfKin' });
    expect((await marias.put('/api/settings', { data: { ownerName: 'Not allowed' } })).status()).toBe(403);
    await Promise.all([ctx.dispose(), marias.dispose()]);
  });

  test('refuses a passphrase that already opens the vault, and a name already used', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const reused = await ctx.post('/api/family-passphrases', { data: { name: 'Maria', passphrase: profile.familyPassphrase } });
    expect(reused.status()).toBe(422);
    expect(await reused.json()).toEqual({ error: 'Some fields need attention', fields: { passphrase: expect.stringMatching(/already opens this vault/) } });
    const sameName = await ctx.post('/api/family-passphrases', { data: { name: 'family', passphrase: maria.passphrase } });
    expect((await sameName.json()).fields).toEqual({ name: 'There is already a family passphrase with this name' });
    await ctx.dispose();
  });

  test('renaming and removing: only the removed passphrase stops working', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const { id } = await (await ctx.post('/api/family-passphrases', { data: maria })).json();
    const renamed = await ctx.patch(`/api/family-passphrases/${id}`, { data: { name: 'Maria (wife)' } });
    expect(await renamed.json()).toMatchObject({ id, name: 'Maria (wife)' });

    const { ctx: marias } = await signIn(profile.id, maria.passphrase);
    expect((await ctx.delete(`/api/family-passphrases/${id}`)).status()).toBe(204);
    // Maria is signed out, and her passphrase no longer opens the vault.
    expect((await marias.get('/api/vault')).status()).toBe(401);
    expect((await signIn(profile.id, maria.passphrase)).res.status()).toBe(401);
    // The owner carries on, and the first family passphrase still works.
    expect((await ctx.get('/api/vault')).status()).toBe(200);
    expect((await signIn(profile.id, profile.familyPassphrase)).res.status()).toBe(200);
    await Promise.all([ctx.dispose(), marias.dispose()]);
  });

  test('the last family passphrase cannot be removed', async ({ tempProfiles }) => {
    const profile = await tempProfiles.create();
    const { ctx } = await signIn(profile.id, profile.ownerPassphrase);
    const res = await ctx.delete('/api/family-passphrases/family');
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/at least one passphrase/);
    await ctx.dispose();
  });

  test('only the owner can see or change them', async ({ family, anonymous }) => {
    expect((await family.get('/api/family-passphrases')).status()).toBe(403);
    expect((await family.post('/api/family-passphrases', { data: maria })).status()).toBe(403);
    expect((await family.delete('/api/family-passphrases/family')).status()).toBe(403);
    expect((await anonymous.get('/api/family-passphrases')).status()).toBe(401);
  });
});
