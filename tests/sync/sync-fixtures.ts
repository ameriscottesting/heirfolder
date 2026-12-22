import { test as base, expect, request, type APIRequestContext, type APIResponse } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildProfile } from '../data/factories';
import { FAKE_GOOGLE_URL, NO_SESSION, SYNC_DATA_DIR, SYNC_URL } from '../support/constants';
import { FakeGoogleControl } from '../support/fake-google-control';
import { TempProfiles, type TempProfile } from '../support/temp-profiles';
import type { SyncStatus } from '../../src/shared/sync';

/**
 * Fixtures for the Google Drive sync tests. Each test gets:
 *  - google:  the fake Google, emptied first (no files, no tokens, no injected failures)
 *  - profile: a new profile of its own on the sync test server, deleted afterwards
 *  - owner:   an API session signed in to that profile, with Google disconnected to start with
 *
 * Connecting a Google account is a setting for the whole server, so these tests run one at a time.
 */

interface SyncFixtures {
  google: FakeGoogleControl;
  profile: TempProfile;
  owner: APIRequestContext;
}

export const test = base.extend<SyncFixtures>({
  google: async ({}, use) => {
    const google = await FakeGoogleControl.connect();
    await google.reset();
    await use(google);
    await google.dispose();
  },
  profile: async ({}, use) => {
    const profiles = new TempProfiles(SYNC_URL);
    await use(await profiles.create(buildProfile({ name: `Sync ${Math.random().toString(36).slice(2, 8)}` })));
    await profiles.cleanup();
  },
  owner: async ({ profile, google }, use) => {
    const ctx = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    await signIn(ctx, profile);
    // Start every test signed out of Google, whatever the last one left behind.
    expect((await ctx.delete('/api/sync')).status()).toBe(200);
    await google.reset();
    await use(ctx);
    await ctx.dispose();
  },
});

export { expect };

export async function signIn(ctx: APIRequestContext, profile: TempProfile, passphrase = profile.ownerPassphrase): Promise<APIResponse> {
  const res = await ctx.post('/api/session', { data: { profileId: profile.id, passphrase } });
  expect(res.status(), await res.text()).toBe(200);
  return res;
}

export async function syncStatus(ctx: APIRequestContext): Promise<SyncStatus> {
  const res = await ctx.get('/api/sync');
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as SyncStatus;
}

/**
 * Connect Google the way the browser does: HeirFolder's link, Google's page (the fake approves at
 * once), then back to HeirFolder's callback. Returns where the callback sends the browser.
 */
export async function connectGoogle(ctx: APIRequestContext): Promise<string> {
  const start = await ctx.post('/api/sync/connect');
  expect(start.status(), await start.text()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  expect(url.startsWith(`${FAKE_GOOGLE_URL}/o/oauth2/v2/auth?`)).toBe(true);
  const consent = await ctx.get(url, { maxRedirects: 0 });
  expect(consent.status()).toBe(302);
  const callback = await ctx.get(consent.headers().location, { maxRedirects: 0 });
  expect(callback.status(), await callback.text()).toBe(302);
  return callback.headers().location;
}

export async function startSync(ctx: APIRequestContext): Promise<SyncStatus> {
  const res = await ctx.post('/api/sync/profile');
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as SyncStatus;
}

/** The profile's vault file as it is on the sync server's disk. */
export const localVault = (profileId: string) => readFile(join(SYNC_DATA_DIR, `${profileId}.kinfolio.json`), 'utf8');
export const tokenFileExists = () => readFile(join(SYNC_DATA_DIR, 'google-token.json'), 'utf8').then(() => true, () => false);
