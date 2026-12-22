import { request } from '@playwright/test';
import { buildAsset } from '../data/factories';
import { FAKE_ACCOUNT, NO_GOOGLE_ACCOUNT_DOMAIN } from '../support/fake-google-server';
import { NO_SESSION, SYNC_URL } from '../support/constants';
import type { VaultData } from '../../src/shared/types';
import { connectGoogle, expect, localVault, signIn, startSync, syncStatus, test, tokenFileExists } from './sync-fixtures';

/**
 * Google Drive sync through the API, against the fake Google. Covers signing in to Google (PKCE,
 * state, consent refused), uploading after edits, pulling the other device's edits, conflicts, and
 * what happens when Google fails.
 */

test.describe.configure({ mode: 'serial' });

const vaultOf = async (ctx: import('@playwright/test').APIRequestContext) => (await (await ctx.get('/api/vault')).json()) as VaultData;

test.describe('connecting Google', () => {
  test('not connected to start with, and the profile is kept on this computer only', async ({ owner }) => {
    const status = await syncStatus(owner);
    expect(status).toMatchObject({ connected: false, account: null, canConnect: true, profile: { state: 'off' } });
  });

  test('@smoke connects through Google\'s page and comes back to Settings', async ({ owner }) => {
    const back = await connectGoogle(owner);
    expect(back).toBe(`${SYNC_URL}/#/settings`);
    expect(await syncStatus(owner)).toMatchObject({ connected: true, account: FAKE_ACCOUNT, connectError: null });
    expect(await tokenFileExists()).toBe(true);
  });

  test('the sign-in link carries PKCE and a state, and asks only for drive.file', async ({ owner }) => {
    const { url } = (await (await owner.post('/api/sync/connect')).json()) as { url: string };
    const params = new URL(url).searchParams;
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(params.get('redirect_uri')).toBe('http://127.0.0.1:4396/oauth/google/callback');
    expect(params.get('state')).toBeTruthy();
  });

  test('a callback HeirFolder didn\'t start is refused', async ({ owner }) => {
    const res = await owner.get('http://127.0.0.1:4396/oauth/google/callback?state=forged&code=4/abc', { maxRedirects: 0 });
    expect(res.status()).toBe(400);
    expect(await res.text()).toContain('was not started by HeirFolder');
    expect((await syncStatus(owner)).connected).toBe(false);
  });

  test('refusing on Google\'s page leaves it disconnected, with the reason', async ({ owner, google }) => {
    await google.set({ deny: true });
    await connectGoogle(owner);
    expect(await syncStatus(owner)).toMatchObject({ connected: false, connectError: expect.stringContaining('access was not allowed') });
  });

  test('no Google token or secret ever appears in an answer', async ({ owner }) => {
    await connectGoogle(owner);
    const body = JSON.stringify(await syncStatus(owner));
    expect(body).not.toMatch(/ya29\.|1\/\/|refresh_token|access_token/);
  });

  test('sync needs the owner: family gets 403, signed out gets 401', async ({ profile }) => {
    const family = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    await signIn(family, profile, profile.familyPassphrase);
    for (const [method, path] of [['GET', '/api/sync'], ['POST', '/api/sync/connect'], ['POST', '/api/sync/now'], ['DELETE', '/api/sync']]) {
      expect((await family.fetch(path, { method })).status(), `${method} ${path}`).toBe(403);
    }
    const anonymous = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    expect((await anonymous.get('/api/sync')).status()).toBe(401);
    await family.dispose();
    await anonymous.dispose();
  });

  test('disconnecting deletes the saved sign-in', async ({ owner }) => {
    await connectGoogle(owner);
    const res = await owner.delete('/api/sync');
    expect(await res.json()).toMatchObject({ connected: false });
    expect(await tokenFileExists()).toBe(false);
  });
});

test.describe('syncing a profile', () => {
  test('needs Google connected first', async ({ owner }) => {
    const res = await owner.post('/api/sync/profile');
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe('Connect Google Drive first');
  });

  test('@smoke uploads the encrypted file, byte for byte', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    expect((await startSync(owner)).profile.state).toBe('synced');
    const file = await google.vaultFile(profile.id);
    expect(file?.content).toBe(await localVault(profile.id));
    expect(file?.content).not.toContain(profile.name);
  });

  test('an edit here is uploaded by itself shortly after', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const revision = (await google.vaultFile(profile.id))!.headRevisionId;
    expect((await owner.post('/api/assets', { data: buildAsset({ name: 'Uploaded by itself' }) })).status()).toBe(201);
    await expect.poll(async () => (await google.vaultFile(profile.id))!.headRevisionId).not.toBe(revision);
    expect((await google.vaultFile(profile.id))!.content).toBe(await localVault(profile.id));
  });

  test('an edit on the phone arrives with Sync now', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => d.assets.push({ ...buildAsset({ name: 'Added on the phone' }), id: 'from-phone' }));
    const res = await owner.post('/api/sync/now');
    expect((await res.json()).profile.state).toBe('synced');
    expect((await vaultOf(owner)).assets.map((a) => a.name)).toContain('Added on the phone');
  });

  test('signing in fetches the phone\'s edit first', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    await owner.delete('/api/session');
    await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => void (d.settings.ownerName = 'Renamed on the phone'));
    await signIn(owner, profile);
    expect((await vaultOf(owner)).settings.ownerName).toBe('Renamed on the phone');
  });

  test('stopping leaves the Drive copy, and edits are no longer uploaded', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    expect((await (await owner.delete('/api/sync/profile')).json()).profile.state).toBe('off');
    const uploads = (await google.stats()).uploads;
    await owner.post('/api/assets', { data: buildAsset() });
    await owner.post('/api/sync/now');
    expect((await google.stats()).uploads).toBe(uploads);
    expect(await google.vaultFile(profile.id)).toBeTruthy();
  });
});

test.describe('conflicts', () => {
  test.beforeEach(async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    // Both sides change before they sync: the phone saves to Drive, then this computer saves too.
    await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => d.assets.push({ ...buildAsset({ name: 'Added on the phone' }), id: 'from-phone' }));
    await owner.post('/api/assets', { data: buildAsset({ name: 'Added on the PC' }) });
    const res = await owner.post('/api/sync/now');
    expect((await res.json()).profile.state).toBe('conflict');
  });

  test('nothing is overwritten while there\'s a conflict', async ({ owner, google, profile }) => {
    expect((await vaultOf(owner)).assets.map((a) => a.name)).toContain('Added on the PC');
    const drive = (await google.vaultFile(profile.id))!.content;
    await owner.post('/api/sync/now');
    expect((await google.vaultFile(profile.id))!.content).toBe(drive);
    const status = await syncStatus(owner);
    expect(status.profile.driveModifiedTime).toMatch(/^\d{4}-/);
  });

  test('the choice must be one of the four', async ({ owner }) => {
    const res = await owner.post('/api/sync/resolve', { data: { choice: 'overwrite' } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.choice).toBeTruthy();
  });

  test('keep this computer\'s copy', async ({ owner, google, profile }) => {
    await owner.post('/api/sync/resolve', { data: { choice: 'device' } }).then(async (r) => expect(r.status(), await r.text()).toBe(200));
    expect((await google.vaultFile(profile.id))!.content).toBe(await localVault(profile.id));
  });

  test('keep the Drive copy', async ({ owner }) => {
    const res = await owner.post('/api/sync/resolve', { data: { choice: 'drive' } });
    expect(await res.json()).toMatchObject({ profile: { state: 'synced' }, signedOut: false });
    const names = (await vaultOf(owner)).assets.map((a) => a.name);
    expect(names).toContain('Added on the phone');
    expect(names).not.toContain('Added on the PC');
  });

  test('merge: both new assets are kept, with nothing to choose', async ({ owner, google, profile }) => {
    const preview = await (await owner.get('/api/sync/merge')).json();
    expect(preview).toMatchObject({ conflicts: [], fromDevice: 1, fromDrive: 1, threeWay: true });
    const res = await owner.post('/api/sync/resolve', { data: { choice: 'merge' } });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ profile: { state: 'synced' }, linksRemoved: 0 });
    const names = (await vaultOf(owner)).assets.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Added on the PC', 'Added on the phone']));
    expect((await google.vaultFile(profile.id))!.content).toBe(await localVault(profile.id));
  });

  test('merge: a record changed on both sides needs a pick, and picks are checked', async ({ owner, google, profile }) => {
    // Settle the first conflict, then make one on the same record.
    await owner.post('/api/sync/resolve', { data: { choice: 'merge' } });
    const mine = (await vaultOf(owner)).assets.find((a) => a.name === 'Added on the phone')!;
    await google.editOnAnotherDevice(profile.id, profile.ownerPassphrase, (d) => void (d.assets.find((a) => a.id === mine.id)!.notes = 'Phone notes'));
    expect((await owner.put(`/api/assets/${mine.id}`, { data: { ...mine, id: undefined, notes: 'PC notes' } })).status()).toBe(200);
    expect((await (await owner.post('/api/sync/now')).json()).profile.state).toBe('conflict');

    const { conflicts } = await (await owner.get('/api/sync/merge')).json();
    expect(conflicts).toEqual([expect.objectContaining({ key: `assets:${mine.id}`, label: 'Added on the phone', differences: [{ field: 'notes', device: 'PC notes', drive: 'Phone notes' }] })]);

    const noPick = await owner.post('/api/sync/resolve', { data: { choice: 'merge' } });
    expect(noPick.status()).toBe(422);
    expect((await noPick.json()).error).toContain('Choose a version for: Added on the phone');
    const badPick = await owner.post('/api/sync/resolve', { data: { choice: 'merge', picks: { [`assets:${mine.id}`]: 'both' } } });
    expect(badPick.status()).toBe(422);
    expect((await syncStatus(owner)).profile.state).toBe('conflict');

    const ok = await owner.post('/api/sync/resolve', { data: { choice: 'merge', picks: { [`assets:${mine.id}`]: 'drive' } } });
    expect(ok.status()).toBe(200);
    expect((await vaultOf(owner)).assets.find((a) => a.id === mine.id)!.notes).toBe('Phone notes');
  });

  test('merge needs a conflict', async ({ owner }) => {
    await owner.post('/api/sync/resolve', { data: { choice: 'device' } });
    expect((await owner.get('/api/sync/merge')).status()).toBe(409);
  });

  test('keep both: the Drive copy becomes another profile', async ({ owner, profile }) => {
    const res = await owner.post('/api/sync/resolve', { data: { choice: 'both' } });
    const body = await res.json();
    expect(body.added.name).toBe(`${profile.name} (Drive copy)`);
    const tiles = (await (await owner.get('/api/profiles')).json()) as { id: string; name: string }[];
    expect(tiles.map((t) => t.name)).toContain(`${profile.name} (Drive copy)`);
    // The copy opens with the same passphrase and holds the phone's version.
    const copy = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    await signIn(copy, { ...profile, id: body.added.id });
    expect((await vaultOf(copy)).assets.map((a) => a.name)).toContain('Added on the phone');
    expect((await copy.delete(`/api/profiles/${body.added.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: body.added.name } })).status()).toBe(204);
    await copy.dispose();
  });
});

test.describe('when Google fails', () => {
  test.beforeEach(async ({ owner }) => {
    await connectGoogle(owner);
    await startSync(owner);
  });

  test('offline: the status says so, then the next sync catches up', async ({ owner, google, profile }) => {
    await google.fail(0, 1, '/drive/');
    await owner.post('/api/assets', { data: buildAsset({ name: 'Made offline' }) });
    const offline = await (await owner.post('/api/sync/now')).json();
    expect(offline.profile).toMatchObject({ state: 'error', message: expect.stringContaining("Couldn't reach Google Drive") });
    const back = await (await owner.post('/api/sync/now')).json();
    expect(back.profile.state).toBe('synced');
    expect((await google.vaultFile(profile.id))!.content).toBe(await localVault(profile.id));
  });

  test('the sign-in was revoked: Settings asks to connect again', async ({ owner, google }) => {
    await google.revokeAll();
    await google.fail(401, 1, '/drive/'); // the current access token is refused too
    await owner.post('/api/assets', { data: buildAsset() });
    await owner.post('/api/sync/now');
    const status = await syncStatus(owner);
    expect(status.connected).toBe(false);
    expect(status.connectError).toContain('Connect Google Drive again');
  });

  test('a Drive copy deleted in Drive is uploaded again', async ({ owner, google, profile }) => {
    await google.trash((await google.vaultFile(profile.id))!.id);
    await owner.post('/api/sync/now');
    expect((await google.vaultFile(profile.id))?.content).toBe(await localVault(profile.id));
  });

  test('a slow Google doesn\'t hold up sign-in for long', async ({ owner, google, profile }) => {
    await owner.delete('/api/session');
    await google.set({ delayMs: 8_000 });
    const started = Date.now();
    await signIn(owner, profile);
    expect(Date.now() - started).toBeLessThan(7_500);
    await google.set({ delayMs: 0 });
  });
});

/**
 * Sharing the vault with family in Google Drive: each family passphrase can be shared with that
 * person's Google account. Drive emails them a link; their HeirFolder opens it with their passphrase.
 */
test.describe('sharing with family', () => {
  const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };

  async function addMaria(owner: import('@playwright/test').APIRequestContext): Promise<string> {
    const res = await owner.post('/api/family-passphrases', { data: maria });
    expect(res.status(), await res.text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  test('@smoke shares the vault file read-only with a family member, and Google emails them', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);

    const res = await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: ' Maria@Example.com ' } });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toMatchObject({ id, name: 'Maria', sharedWith: { email: 'maria@example.com', sharedAt: expect.any(String) } });

    const file = await google.vaultFile(profile.id);
    expect(file!.sharedWith).toEqual([expect.objectContaining({ role: 'reader', emailAddress: 'maria@example.com' })]);
    const [invite] = await google.invitations();
    expect(invite).toMatchObject({ fileId: file!.id, to: 'maria@example.com' });
    expect(invite.message).toContain(`${profile.name} shared their HeirFolder vault with you`);
    expect(invite.message).toContain('Open a vault shared with me');
    expect(invite.message).not.toContain(maria.passphrase);

    expect(await (await owner.get('/api/family-passphrases/sharing')).json()).toEqual({ active: { [id]: true } });
  });

  test('stopping sharing removes their access in Drive', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);
    await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });

    const res = await owner.delete(`/api/family-passphrases/${id}/share`);
    expect(await res.json()).toMatchObject({ id, sharedWith: null });
    expect((await google.vaultFile(profile.id))!.sharedWith).toEqual([]);
  });

  test('sharing with a different account takes access away from the old one', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);
    await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria.old@example.com' } });
    await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });
    expect((await google.vaultFile(profile.id))!.sharedWith.map((p) => p.emailAddress)).toEqual(['maria@example.com']);
  });

  test('removing a family passphrase also stops sharing with that person', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);
    await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });
    expect((await owner.delete(`/api/family-passphrases/${id}`)).status()).toBe(204);
    expect((await google.vaultFile(profile.id))!.sharedWith).toEqual([]);
  });

  test('a share lost in Drive shows as no longer active', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);
    await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });
    // The file in Drive is deleted, so the next sync uploads a new one, which isn't shared.
    await google.trash((await google.vaultFile(profile.id))!.id);
    expect((await owner.post('/api/sync/now')).status()).toBe(200);
    expect((await google.vaultFile(profile.id))!.sharedWith).toEqual([]);
    expect(await (await owner.get('/api/family-passphrases/sharing')).json()).toEqual({ active: { [id]: false } });
  });

  test('needs Google Drive sync on for the profile', async ({ owner }) => {
    const id = await addMaria(owner);
    let res = await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe('Connect Google Drive first');
    await connectGoogle(owner);
    res = await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'maria@example.com' } });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/Turn on Google Drive sync for this profile first/);
  });

  test('checks the address, and explains an address Google can\'t share with', async ({ owner }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const id = await addMaria(owner);
    let res = await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: 'not an email' } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields).toEqual({ email: 'Enter an email address like maria@gmail.com' });
    res = await owner.post(`/api/family-passphrases/${id}/share`, { data: { email: `maria@${NO_GOOGLE_ACCOUNT_DOMAIN}` } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.email).toMatch(/needs to be the person's Google account/);
  });

  test('family members can\'t share or see sharing', async ({ profile }) => {
    const family = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    await family.post('/api/session', { data: { profileId: profile.id, passphrase: profile.familyPassphrase } });
    expect((await family.post('/api/family-passphrases/family/share', { data: { email: 'x@example.com' } })).status()).toBe(403);
    expect((await family.get('/api/family-passphrases/sharing')).status()).toBe(403);
    await family.dispose();
  });
});

test.describe('opening a vault shared with you', () => {
  /** What the family member's HeirFolder does: pick the file in Google's picker, then open it. */
  async function pickInGoogle(ctx: import('@playwright/test').APIRequestContext): Promise<string> {
    const start = await ctx.post('/api/shared/pick');
    expect(start.status(), await start.text()).toBe(200);
    const { url } = (await start.json()) as { url: string };
    const consent = await ctx.get(url, { maxRedirects: 0 });
    expect(consent.status()).toBe(302);
    const callback = await ctx.get(consent.headers().location, { maxRedirects: 0 });
    expect(callback.status(), await callback.text()).toBe(302);
    return callback.headers().location;
  }

  test('the launch screen can offer it, before anyone signs in', async () => {
    const anyone = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    expect(await (await anyone.get('/api/shared/available')).json()).toEqual({ canPick: true });
    await anyone.dispose();
  });

  test('the picker link asks for consent, opens Google\'s file picker and asks only for drive.file', async ({ owner }) => {
    const { url } = (await (await owner.post('/api/shared/pick')).json()) as { url: string };
    const params = new URL(url).searchParams;
    expect(params.get('trigger_onepick')).toBe('true');
    expect(params.get('prompt')).toBe('consent');
    expect(params.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(params.get('code_challenge_method')).toBe('S256');
  });

  test('@smoke picks the shared file, opens it with a family passphrase, and keeps a copy in their own Drive', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const source = (await google.vaultFile(profile.id))!;
    await google.set({ pick: [source.id] });

    const family = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
    expect(await pickInGoogle(family)).toBe(`${SYNC_URL}/#/shared?file=${source.id}`);
    const name = `From ${profile.name}`.slice(0, 40);
    const res = await family.post('/api/shared/open', { data: { fileId: source.id, name, passphrase: profile.familyPassphrase } });
    expect(res.status(), await res.text()).toBe(201);
    const opened = (await res.json()) as { id: string; name: string };
    try {
      const copies = (await google.files()).filter((f) => f.appProperties.kinfolioSharedCopy === 'true');
      expect(copies).toHaveLength(1);
      expect(copies[0].content).toBe(source.content);

      const signedIn = await family.post('/api/session', { data: { profileId: opened.id, passphrase: profile.familyPassphrase } });
      expect(signedIn.status(), await signedIn.text()).toBe(200);
      expect(await (await family.get('/api/shared')).json()).toMatchObject({ from: profile.name, lost: false, inOwnDrive: true, lastRefreshedAt: expect.any(String) });
      const refreshed = await family.post('/api/shared/refresh');
      expect(refreshed.status()).toBe(200);
    } finally {
      // Clean up with the owner passphrase, which opens the copy too.
      const cleanup = await request.newContext({ baseURL: SYNC_URL, storageState: NO_SESSION });
      await cleanup.post('/api/session', { data: { profileId: opened.id, passphrase: profile.ownerPassphrase } });
      expect((await cleanup.delete(`/api/profiles/${opened.id}`, { data: { ownerPassphrase: profile.ownerPassphrase, confirmName: opened.name } })).status()).toBe(204);
      await cleanup.dispose();
      await family.dispose();
    }
  });

  test('picking nothing comes back with a reason', async ({ owner }) => {
    expect(await pickInGoogle(owner)).toBe(`${SYNC_URL}/#/shared?error=none-picked`);
  });

  test('a file HeirFolder can\'t see, a wrong passphrase and a bad id are refused', async ({ owner, google, profile }) => {
    await connectGoogle(owner);
    await startSync(owner);
    const source = (await google.vaultFile(profile.id))!;
    const wrong = await owner.post('/api/shared/open', { data: { fileId: source.id, name: 'Shared copy', passphrase: 'not-the-passphrase-at-all' } });
    expect(wrong.status()).toBe(422);
    expect((await wrong.json()).fields).toMatchObject({ passphrase: expect.any(String) });
    expect((await owner.post('/api/shared/open', { data: { fileId: 'no-such-file', name: 'Shared copy', passphrase: profile.familyPassphrase } })).status()).toBe(404);
    expect((await owner.post('/api/shared/open', { data: { fileId: '../etc', name: 'Shared copy', passphrase: profile.familyPassphrase } })).status()).toBe(422);
  });

  test('a profile that isn\'t a shared copy has no shared status', async ({ owner }) => {
    expect(await (await owner.get('/api/shared')).json()).toBeNull();
  });
});
