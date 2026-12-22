import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { KdfParams } from '../../src/core/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';
import { DriveError } from '../../src/core/drive';
import { ProfileRegistry, ProfileValidationError } from '../../src/core/profiles';
import { SHARED_FILE, SharedCopies } from '../../src/core/shared-copies';
import { MemoryStorage } from '../../src/core/storage';
import { SyncError, type DriveAccount } from '../../src/core/sync';
import { nodeCrypto } from '../../src/server/node-crypto';
import { startFakeGoogle, type FakeGoogle } from '../support/fake-google-server';

/**
 * The family side of "Share with family": opening a vault someone shared in Google Drive, keeping a
 * copy in the family member's own Drive, and refreshing it each time it's opened. Against the fake
 * Google over real HTTP. The fake has one Drive, so "shared with you" is simply a file in it.
 */

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const FAMILY = DEMO_PASSPHRASES.nextOfKin;
const NOW = new Date('2026-12-01T09:00:00.000Z');

let google: FakeGoogle;
before(async () => (google = await startFakeGoogle()));
after(() => google.close());
beforeEach(() => google.reset());

/** The owner's vault, as their HeirFolder wrote it, with the owner name given. */
async function ownerVault(ownerName = 'Alex Morgan'): Promise<{ text: string; profiles: ProfileRegistry; storage: MemoryStorage }> {
  const storage = new MemoryStorage();
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  const data = buildDemoVault();
  data.settings.ownerName = ownerName;
  await profiles.writeDemo(data, DEMO_PASSPHRASES);
  return { text: (await storage.read('demo.kinfolio.json'))!, profiles, storage };
}

/** The owner's file "shared with" the family member, as the owner's HeirFolder names it in Drive. */
const shareOwnerVault = async (ownerName?: string) => google.addVault('demo.kinfolio.json', (await ownerVault(ownerName)).text, 'Alex');

function familyDevice(options: { pick?: string[] | null; pickUrl?: boolean; refreshTimeoutMs?: number } = {}) {
  const storage = new MemoryStorage();
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  let token: string | null = null;
  const account: DriveAccount & { signedIn: boolean } = {
    signedIn: true,
    connected: async () => account.signedIn,
    token: async (fresh = false) => {
      if (!account.signedIn) throw new DriveError(401, 'not connected');
      if (fresh || !token) token = google.issueAccessToken();
      return token;
    },
    disconnect: async () => void (account.signedIn = false),
  };
  if (options.pick !== null && !options.pickUrl) account.pick = async () => options.pick ?? [];
  if (options.pickUrl) account.pickUrl = async (returnTo) => `https://accounts.example/pick?return=${encodeURIComponent(returnTo)}`;
  let now = NOW;
  const shared = new SharedCopies({
    storage,
    profiles,
    account,
    drive: { endpoints: { api: `${google.url}/drive/v3`, upload: `${google.url}/upload/drive/v3` }, timeoutMs: 2_000 },
    refreshTimeoutMs: options.refreshTimeoutMs,
    now: () => now,
  });
  return { storage, profiles, shared, account, later: (days: number) => (now = new Date(NOW.getTime() + days * 86_400_000)) };
}

async function familyOwnerName(profiles: ProfileRegistry, id: string): Promise<string> {
  const store = (await profiles.store(id))!;
  await store.signIn(FAMILY);
  return store.read().settings.ownerName;
}

const ownCopies = () => google.files().filter((f) => f.appProperties.kinfolioSharedCopy === 'true');

describe('picking the shared vault', () => {
  test('a phone shows Google’s file picker and gets the files picked', async () => {
    const family = familyDevice({ pick: ['file-1'] });
    assert.equal(family.shared.canPick, true);
    assert.deepEqual(await family.shared.pick(undefined), { fileIds: ['file-1'] });
  });

  test('nothing picked is an error the person can act on', async () => {
    const family = familyDevice({ pick: [] });
    await assert.rejects(family.shared.pick(undefined), (err: SyncError) => err.status === 409 && /No file was picked/.test(err.message));
  });

  test('on a computer it gives the picker’s address, which comes back to HeirFolder', async () => {
    const family = familyDevice({ pickUrl: true });
    const result = await family.shared.pick('http://127.0.0.1:4310/');
    assert.match(result.url!, /^https:\/\/accounts\.example\/pick\?return=/);
    await assert.rejects(family.shared.pick(undefined), (err: SyncError) => err.status === 400);
  });

  test('without a picker, there is no way to pick', async () => {
    const family = familyDevice({ pick: null });
    assert.equal(family.shared.canPick, false);
    await assert.rejects(family.shared.pick(undefined), (err: SyncError) => err.status === 404);
  });
});

describe('opening it', () => {
  test('adds a profile that opens with the family passphrase, and a copy in their own Drive', async () => {
    const source = await shareOwnerVault();
    const family = familyDevice();
    const profile = await family.shared.open(source.id, { name: 'Alex', passphrase: FAMILY });
    assert.equal(profile.name, 'Alex');
    assert.equal(await familyOwnerName(family.profiles, profile.id), 'Alex Morgan');
    const [copy] = ownCopies();
    assert.ok(copy, 'a copy in their own HeirFolder folder');
    assert.notEqual(copy.id, source.id);
    assert.equal(copy.content, source.content);
    assert.equal(copy.appProperties.kinfolioProfile, 'Alex');
    assert.deepEqual(await family.shared.status(profile.id), {
      from: 'Alex',
      lastRefreshedAt: NOW.toISOString(),
      lost: false,
      message: 'A copy of Alex’s vault, refreshed each time you open it.',
      inOwnDrive: true,
    });
  });

  test('remembers Drive ids and times only, nothing secret', async () => {
    const source = await shareOwnerVault();
    const family = familyDevice();
    await family.shared.open(source.id, { name: 'Alex', passphrase: FAMILY });
    const saved = (await family.storage.read(SHARED_FILE))!;
    assert.ok(saved.includes(source.id));
    assert.ok(!saved.includes(FAMILY));
    assert.ok(!saved.includes('Alex Morgan'));
  });

  test('refuses a wrong passphrase, and adds nothing', async () => {
    const source = await shareOwnerVault();
    const family = familyDevice();
    await assert.rejects(family.shared.open(source.id, { name: 'Alex', passphrase: 'not the passphrase at all' }), ProfileValidationError);
    assert.equal((await family.profiles.list()).length, 0);
    assert.equal(ownCopies().length, 0);
  });

  test('a file HeirFolder can’t see asks to pick it again', async () => {
    const family = familyDevice();
    await assert.rejects(family.shared.open('no-such-file', { name: 'Alex', passphrase: FAMILY }), (err: SyncError) => err.status === 404 && /Pick it again/.test(err.message));
  });

  test('a file that isn’t a vault is refused', async () => {
    const other = google.addVault('notes.kinfolio.json', '{"hello":"world"}', 'Notes');
    const family = familyDevice();
    await assert.rejects(family.shared.open(other.id, { name: 'Notes', passphrase: FAMILY }), (err: SyncError) => err.status === 422);
  });

  test('needs Google Drive connected', async () => {
    const source = await shareOwnerVault();
    const family = familyDevice();
    family.account.signedIn = false;
    await assert.rejects(family.shared.open(source.id, { name: 'Alex', passphrase: FAMILY }), (err: SyncError) => err.status === 409);
  });

  test('a profile that isn’t a shared copy has no status', async () => {
    const family = familyDevice();
    assert.equal(await family.shared.status('demo'), null);
    assert.equal(await family.shared.refresh('demo'), null);
  });
});

describe('refreshing it', () => {
  async function opened() {
    const owner = await ownerVault();
    const source = google.addVault('demo.kinfolio.json', owner.text, 'Alex');
    const family = familyDevice();
    const profile = await family.shared.open(source.id, { name: 'Alex', passphrase: FAMILY });
    return { owner, source, family, id: profile.id };
  }

  test('takes in the owner’s changes, and updates the copy in their own Drive', async () => {
    const { owner, source, family, id } = await opened();
    // The owner's HeirFolder saves a change, and it reaches the shared file.
    const store = (await owner.profiles.store('demo'))!;
    await store.signIn(DEMO_PASSPHRASES.owner);
    await store.update((v) => void (v.settings.ownerName = 'Alex M.'));
    google.editRemote(source.id, (await owner.storage.read('demo.kinfolio.json'))!);

    family.later(10);
    const status = await family.shared.refresh(id);
    assert.equal(status!.lastRefreshedAt, new Date(NOW.getTime() + 10 * 86_400_000).toISOString());
    assert.equal(status!.lost, false);
    assert.equal(await familyOwnerName(family.profiles, id), 'Alex M.');
    assert.equal(ownCopies()[0].content, google.files().find((f) => f.id === source.id)!.content);
  });

  test('an unchanged file just updates the time', async () => {
    const { family, id } = await opened();
    const uploads = google.stats().uploads;
    family.later(1);
    const status = await family.shared.refresh(id);
    assert.equal(status!.lastRefreshedAt, new Date(NOW.getTime() + 86_400_000).toISOString());
    assert.equal(google.stats().uploads, uploads);
  });

  test('if the owner stops sharing, the copy is kept as it was', async () => {
    const { source, family, id } = await opened();
    google.trash(source.id);
    family.later(5);
    const status = await family.shared.refresh(id);
    assert.equal(status!.lost, true);
    assert.equal(status!.lastRefreshedAt, NOW.toISOString(), 'still the last time it was refreshed');
    assert.match(status!.message, /can’t be reached any more/);
    assert.equal(await familyOwnerName(family.profiles, id), 'Alex Morgan');
    assert.equal(ownCopies().length, 1, 'their own copy is still in their Drive');
  });

  test('a different vault in its place is refused, and the copy kept', async () => {
    const { source, family, id } = await opened();
    google.editRemote(source.id, (await ownerVault('Someone else')).text);
    const status = await family.shared.refresh(id);
    assert.match(status!.message, /different vault/);
    assert.equal(await familyOwnerName(family.profiles, id), 'Alex Morgan');
  });

  test('if Google Drive can’t be reached, it says so and tries next time', async () => {
    const { family, id } = await opened();
    google.fail(503, 10);
    const status = await family.shared.refresh(id);
    assert.equal(status!.lost, false);
    assert.equal(status!.lastRefreshedAt, NOW.toISOString());
    assert.match(status!.message, /Couldn’t reach Google Drive|Couldn’t refresh/);
  });

  test('remakes the copy in their own Drive if it was deleted', async () => {
    const { family, id } = await opened();
    google.trash(ownCopies()[0].id);
    await family.shared.refresh(id);
    assert.equal(ownCopies().filter((f) => !f.trashed).length, 1);
  });

  test('opening the profile refreshes it first, but doesn’t wait long', async () => {
    const { source, family, id } = await opened();
    google.trash(source.id);
    await family.shared.beforeSignIn(id);
    assert.equal((await family.shared.status(id))!.lost, true);
  });

  test('forgets a deleted profile', async () => {
    const { family, id } = await opened();
    await family.shared.forget(id);
    assert.equal(await family.shared.status(id), null);
  });
});
