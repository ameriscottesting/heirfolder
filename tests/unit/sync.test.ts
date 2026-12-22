import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { KdfParams, VaultFile } from '../../src/core/crypto';
import type { VaultData } from '../../src/shared/types';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';
import { DRIVE_FOLDER_NAME, DriveError, OLD_DRIVE_FOLDER_NAME } from '../../src/core/drive';
import { ProfileRegistry } from '../../src/core/profiles';
import { MemoryStorage } from '../../src/core/storage';
import { sha256, SYNC_FILE, SyncEngine, SyncError, type DriveAccount } from '../../src/core/sync';
import { VaultStore } from '../../src/core/vault-store';
import { nodeCrypto } from '../../src/server/node-crypto';
import { FAKE_ACCOUNT, startFakeGoogle, type FakeGoogle } from '../support/fake-google-server';

/**
 * Google Drive sync, end to end against the fake Google (tests/support/fake-google-server.ts) over
 * real HTTP. Each "device" is its own in-memory data folder and profile registry, so a test can play
 * the PC and the phone at once, the way the real thing is used.
 */

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const OWNER = DEMO_PASSPHRASES.owner;

let google: FakeGoogle;
before(async () => (google = await startFakeGoogle()));
after(() => google.close());
beforeEach(() => google.reset());

/** A signed-in Google account that hands out the fake's tokens. */
function testAccount(): DriveAccount & { signedIn: boolean; disconnects: number } {
  let token: string | null = null;
  const account = {
    signedIn: true,
    disconnects: 0,
    connected: async () => account.signedIn,
    token: async (fresh = false) => {
      if (!account.signedIn) throw new DriveError(401, 'not connected');
      if (fresh || !token) token = google.issueAccessToken();
      return token;
    },
    disconnect: async () => {
      account.signedIn = false;
      account.disconnects++;
    },
  };
  return account;
}

interface Device {
  storage: MemoryStorage;
  profiles: ProfileRegistry;
  sync: SyncEngine;
  account: ReturnType<typeof testAccount>;
}

function device(options: { pushDelayMs?: number; pullTimeoutMs?: number } = {}): Device {
  const storage = new MemoryStorage();
  const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
  const account = testAccount();
  const sync = new SyncEngine({
    storage,
    profiles,
    account,
    drive: { endpoints: { api: `${google.url}/drive/v3`, upload: `${google.url}/upload/drive/v3` }, timeoutMs: 2_000 },
    pushDelayMs: options.pushDelayMs ?? 60_000,
    pullTimeoutMs: options.pullTimeoutMs,
  });
  return { storage, profiles, sync, account };
}

/** The PC: has the demo profile and has started syncing it. */
async function pcWithSyncedDemo(options?: Parameters<typeof device>[0]): Promise<Device> {
  const pc = device(options);
  await pc.profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
  const status = await pc.sync.enable('demo');
  assert.equal(status.state, 'synced');
  return pc;
}

/** The phone: opened the same vault file (as "Demo", so the same file name) and started syncing. */
async function phoneLinkedTo(pc: Device): Promise<Device> {
  const phone = device();
  const vault = (await pc.storage.read('demo.kinfolio.json'))!;
  await phone.profiles.importVault({ name: 'Demo', passphrase: OWNER, vault });
  assert.equal((await phone.sync.enable('demo')).state, 'synced');
  return phone;
}

async function signIn(d: Device, id = 'demo'): Promise<VaultStore> {
  const store = (await d.profiles.store(id))!;
  await store.signIn(OWNER);
  return store;
}

const driveVault = () => google.files().find((f) => f.name === 'demo.kinfolio.json')!;
const localVault = async (d: Device, file = 'demo.kinfolio.json') => (await d.storage.read(file))!;
const ownerName = async (d: Device, id = 'demo') => (await signIn(d, id)).read().settings.ownerName;

async function rename(d: Device, name: string): Promise<void> {
  const store = await signIn(d);
  await store.update((v) => void (v.settings.ownerName = name));
}

describe('starting to sync', () => {
  test('uploads the encrypted vault, exactly as it is on disk, into a HeirFolder folder', async () => {
    const pc = await pcWithSyncedDemo();
    const folder = google.files().find((f) => f.mimeType === 'application/vnd.google-apps.folder')!;
    assert.equal(folder.name, DRIVE_FOLDER_NAME);
    const file = driveVault();
    assert.deepEqual(file.parents, [folder.id]);
    assert.equal(file.content, await localVault(pc));
    assert.equal(file.appProperties.kinfolioProfile, 'Demo');
    // Only ciphertext leaves the device.
    assert.ok(!file.content.includes('Alex Morgan'));
    assert.equal((JSON.parse(file.content) as VaultFile).format, 'kinfolio-vault');
  });

  test('remembers the Drive file and the fingerprint, nothing secret', async () => {
    const pc = await pcWithSyncedDemo();
    const state = JSON.parse((await pc.storage.read(SYNC_FILE))!) as { profiles: Record<string, Record<string, unknown>> };
    assert.equal(state.profiles.demo.fileId, driveVault().id);
    assert.equal(state.profiles.demo.baseRevision, driveVault().headRevisionId);
    assert.equal(state.profiles.demo.baseHash, await sha256(await localVault(pc)));
    assert.ok(!JSON.stringify(state).includes(OWNER));
  });

  test('reuses the HeirFolder folder instead of making another', async () => {
    const pc = await pcWithSyncedDemo();
    await pc.profiles.create({ name: 'Second', ownerPassphrase: 'second-owner-pass', familyPassphrase: 'second-family-pass' }, buildDemoVault());
    await pc.sync.enable('second');
    assert.equal(google.files().filter((f) => f.name === DRIVE_FOLDER_NAME).length, 1);
    assert.equal(google.files().filter((f) => f.name.endsWith('.kinfolio.json')).length, 2);
  });

  test('renames the Kinfolio folder an older version made, and keeps using it', async () => {
    const old = google.addFolder(OLD_DRIVE_FOLDER_NAME);
    await pcWithSyncedDemo();
    const folders = google.files().filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
    assert.deepEqual(folders.map((f) => [f.id, f.name]), [[old.id, DRIVE_FOLDER_NAME]]);
    assert.deepEqual(driveVault().parents, [old.id]);
  });

  test('a vault in an old Kinfolio folder is still found and linked to', async () => {
    google.addFolder(OLD_DRIVE_FOLDER_NAME);
    const pc = device();
    await pc.profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    const original = google.addVault('demo.kinfolio.json', (await localVault(pc)), 'Demo');
    const status = await pc.sync.enable('demo');
    assert.equal(status.state, 'synced');
    assert.equal(google.files().filter((f) => f.name === 'demo.kinfolio.json').length, 1);
    assert.equal(driveVault().id, original.id);
    assert.ok(google.files().some((f) => f.name === DRIVE_FOLDER_NAME && f.id === original.parents[0]));
  });

  test('a second device links to the copy already in Drive instead of uploading another', async () => {
    const pc = await pcWithSyncedDemo();
    await phoneLinkedTo(pc);
    assert.equal(google.files().filter((f) => f.name === 'demo.kinfolio.json').length, 1);
    assert.equal(google.stats().uploads, 1);
  });

  test('linking to a Drive copy that differs is a conflict, and neither copy is overwritten', async () => {
    const pc = await pcWithSyncedDemo();
    await rename(pc, 'Changed on the PC');
    await pc.sync.sync('demo');
    const phone = device();
    await phone.profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    const before = await localVault(phone);
    const status = await phone.sync.enable('demo');
    assert.equal(status.state, 'conflict');
    assert.equal(await localVault(phone), before);
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('needs a connected Google account', async () => {
    const pc = device();
    await pc.profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    pc.account.signedIn = false;
    await assert.rejects(pc.sync.enable('demo'), (err: SyncError) => err.status === 409);
  });

  test('status: off until the profile is synced, then synced with a time', async () => {
    const pc = device();
    await pc.profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.equal((await pc.sync.status('demo')).profile.state, 'off');
    await pc.sync.enable('demo');
    const status = await pc.sync.status('demo');
    assert.equal(status.connected, true);
    assert.equal(status.profile.state, 'synced');
    assert.match(status.profile.lastSyncedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('keeping devices in step', () => {
  test('nothing changed anywhere: nothing is uploaded or downloaded', async () => {
    const pc = await pcWithSyncedDemo();
    const before = google.stats();
    assert.equal((await pc.sync.sync('demo')).state, 'synced');
    assert.equal(google.stats().uploads, before.uploads);
    assert.equal(google.stats().downloads, before.downloads);
  });

  test('a change on this device is uploaded as a new Drive revision', async () => {
    const pc = await pcWithSyncedDemo();
    const revision = driveVault().headRevisionId;
    await rename(pc, 'Alex M.');
    await pc.sync.sync('demo');
    assert.notEqual(driveVault().headRevisionId, revision);
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('saving uploads by itself once edits stop', async () => {
    const pc = await pcWithSyncedDemo({ pushDelayMs: 20 });
    const store = await signIn(pc);
    await store.update((v) => void (v.settings.ownerName = 'One'));
    await store.update((v) => void (v.settings.ownerName = 'Two'));
    const uploadsBefore = google.stats().uploads;
    await new Promise((r) => setTimeout(r, 150));
    await pc.sync.flush();
    assert.equal(google.stats().uploads, uploadsBefore + 1, 'two quick saves make one upload');
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('a change from the other device is downloaded, and shows at once for someone signed in', async () => {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    const phoneStore = await signIn(phone);
    await rename(pc, 'Edited on the PC');
    await pc.sync.sync('demo');
    assert.equal((await phone.sync.sync('demo')).state, 'synced');
    assert.equal(await localVault(phone), await localVault(pc));
    assert.equal(phoneStore.read().settings.ownerName, 'Edited on the PC');
  });

  test('edits go both ways, one after the other', async () => {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    await rename(pc, 'From the PC');
    await pc.sync.sync('demo');
    await phone.sync.sync('demo');
    await rename(phone, 'From the phone');
    await phone.sync.sync('demo');
    await pc.sync.sync('demo');
    assert.equal(await ownerName(pc), 'From the phone');
    assert.equal((await pc.sync.status('demo')).profile.state, 'synced');
  });

  test('a downloaded copy is not written over a save made while it was downloading', async () => {
    const storage = new MemoryStorage();
    const profiles = new ProfileRegistry(storage, nodeCrypto, { kdf: FAST });
    await profiles.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    const store = (await profiles.store('demo'))!;
    const other = await storage.read('demo.kinfolio.json');
    assert.equal(await store.replaceFile(other!, () => false), 'changed');
  });

  test('before sign-in, the latest copy is fetched from Drive', async () => {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    await rename(pc, 'Latest');
    await pc.sync.sync('demo');
    await phone.sync.beforeSignIn('demo');
    assert.equal(await ownerName(phone), 'Latest');
  });

  test('sign-in waits only so long for a slow Drive', async () => {
    const pc = await pcWithSyncedDemo();
    const slow = device({ pullTimeoutMs: 100 });
    await slow.profiles.importVault({ name: 'Demo', passphrase: OWNER, vault: await localVault(pc) });
    await slow.sync.enable('demo');
    google.set({ delayMs: 1_500 });
    const started = Date.now();
    await slow.sync.beforeSignIn('demo');
    assert.ok(Date.now() - started < 1_000, `waited ${Date.now() - started} ms`);
    google.set({ delayMs: 0 });
    await slow.sync.sync('demo'); // let the slow one finish before the next test
  });
});

describe('conflicts', () => {
  async function conflicted(): Promise<{ pc: Device; phone: Device }> {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    await rename(pc, 'PC version');
    await pc.sync.sync('demo');
    await rename(phone, 'Phone version');
    const status = await phone.sync.sync('demo');
    assert.equal(status.state, 'conflict');
    assert.ok(status.driveModifiedTime);
    return { pc, phone };
  }

  test('changed on both devices: nothing is overwritten until the owner chooses', async () => {
    const { pc, phone } = await conflicted();
    assert.equal(await ownerName(phone), 'Phone version');
    assert.equal(driveVault().content, await localVault(pc));
    // Saving again doesn't upload over the Drive copy either.
    await rename(phone, 'Phone again');
    assert.equal((await phone.sync.sync('demo')).state, 'conflict');
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('keep this device\'s copy: it replaces the Drive copy', async () => {
    const { phone } = await conflicted();
    const { status } = await phone.sync.resolve('demo', 'device');
    assert.equal(status.state, 'synced');
    assert.equal(driveVault().content, await localVault(phone));
  });

  test('keep the Drive copy: it replaces this device\'s copy, and the open session sees it', async () => {
    const { phone } = await conflicted();
    const store = await signIn(phone);
    const { status } = await phone.sync.resolve('demo', 'drive');
    assert.equal(status.state, 'synced');
    assert.equal(await localVault(phone), driveVault().content);
    assert.equal(store.read().settings.ownerName, 'PC version');
  });

  test('keep both: the Drive copy becomes its own profile, and this copy goes to Drive', async () => {
    const { phone } = await conflicted();
    const { status, added } = await phone.sync.resolve('demo', 'both');
    assert.equal(status.state, 'synced');
    assert.deepEqual(added, { id: 'demo-drive-copy', name: 'Demo (Drive copy)' });
    assert.equal(await ownerName(phone, added!.id), 'PC version');
    assert.equal(await ownerName(phone), 'Phone version');
    assert.equal(driveVault().content, await localVault(phone));
  });

  test('keep both twice: the second copy gets a number', async () => {
    const { phone } = await conflicted();
    await phone.profiles.adopt('Demo (Drive copy)', await localVault(phone));
    const { added } = await phone.sync.resolve('demo', 'both');
    assert.equal(added!.name, 'Demo (Drive copy) (2)');
  });

  test('there must be a conflict to settle', async () => {
    const pc = await pcWithSyncedDemo();
    await assert.rejects(pc.sync.resolve('demo', 'drive'), (err: SyncError) => err.status === 409);
  });

  test('a different vault in Drive is never pulled in automatically', async () => {
    const pc = await pcWithSyncedDemo();
    // Someone put a different vault (other passphrases) under the same name.
    const other = device();
    await other.profiles.create({ name: 'Demo', ownerPassphrase: 'someone-else-pass', familyPassphrase: 'someone-else-fam' }, buildDemoVault());
    google.editRemote(driveVault().id, await localVault(other));
    const before = await localVault(pc);
    assert.equal((await pc.sync.sync('demo')).state, 'conflict');
    assert.equal(await localVault(pc), before);
  });

  test('keeping a Drive copy that is a different vault signs everyone out of the old one', async () => {
    const pc = await pcWithSyncedDemo();
    const store = await signIn(pc);
    const other = device();
    await other.profiles.create({ name: 'Demo', ownerPassphrase: 'someone-else-pass', familyPassphrase: 'someone-else-fam' }, buildDemoVault());
    google.editRemote(driveVault().id, await localVault(other));
    await pc.sync.sync('demo');
    await pc.sync.resolve('demo', 'drive');
    assert.throws(() => store.read(), /locked/);
    await (await pc.profiles.store('demo'))!.signIn('someone-else-pass');
  });
});

describe('merging record by record', () => {
  /** PC and phone each change something different (or the same thing), then the phone syncs. */
  async function conflictedWith(pcChange: (v: VaultData) => void, phoneChange: (v: VaultData) => void) {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    await (await signIn(pc)).update(pcChange);
    await pc.sync.sync('demo');
    const phoneStore = await signIn(phone);
    await phoneStore.update(phoneChange);
    assert.equal((await phone.sync.sync('demo')).state, 'conflict');
    return { pc, phone, phoneStore };
  }

  test('different records changed: both changes kept, nothing to choose, and the result is synced', async () => {
    const { pc, phone, phoneStore } = await conflictedWith(
      (v) => void (v.assets[0].notes = 'From the PC'),
      (v) => void (v.assets[1].notes = 'From the phone'),
    );
    const preview = await phone.sync.mergePreview('demo');
    assert.deepEqual(preview, { conflicts: [], fromDevice: 1, fromDrive: 1, threeWay: true });
    const { status } = await phone.sync.resolve('demo', 'merge');
    assert.equal(status.state, 'synced');
    assert.equal(phoneStore.read().assets[0].notes, 'From the PC');
    assert.equal(phoneStore.read().assets[1].notes, 'From the phone');
    assert.equal(driveVault().content, await localVault(phone));
    // And the PC gets the merged copy on its next sync.
    await pc.sync.sync('demo');
    const pcData = (await signIn(pc)).read();
    assert.equal(pcData.assets[1].notes, 'From the phone');
  });

  test('the same record changed on both: a choice is needed, and the chosen version is kept', async () => {
    const { phone, phoneStore } = await conflictedWith(
      (v) => void (v.assets[0].name = 'PC name'),
      (v) => void (v.assets[0].name = 'Phone name'),
    );
    const { conflicts } = await phone.sync.mergePreview('demo');
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0].differences, [{ field: 'name', device: 'Phone name', drive: 'PC name' }]);
    await assert.rejects(phone.sync.resolve('demo', 'merge'), (err: SyncError) => err.status === 422);
    assert.equal((await phone.sync.status('demo')).profile.state, 'conflict', 'still waiting for a choice');
    await phone.sync.resolve('demo', 'merge', { [conflicts[0].key]: 'drive' });
    assert.equal(phoneStore.read().assets[0].name, 'PC name');
  });

  test('uses the last shared version from Drive\'s history, so a deletion on one side wins', async () => {
    let removed = '';
    const { phone, phoneStore } = await conflictedWith(
      (v) => void (removed = v.documents.pop()!.id),
      (v) => void (v.assets[0].notes = 'Phone edit'),
    );
    await phone.sync.resolve('demo', 'merge');
    assert.ok(!phoneStore.read().documents.some((d) => d.id === removed));
  });

  test('if Drive dropped that version, it merges two-way: nothing is deleted', async () => {
    let removed = '';
    const { phone, phoneStore } = await conflictedWith(
      (v) => void (removed = v.documents.pop()!.id),
      (v) => void (v.assets[0].notes = 'Phone edit'),
    );
    google.forgetHistory();
    const preview = await phone.sync.mergePreview('demo');
    assert.equal(preview.threeWay, false);
    await phone.sync.resolve('demo', 'merge', Object.fromEntries(preview.conflicts.map((c) => [c.key, 'device' as const])));
    assert.ok(phoneStore.read().documents.some((d) => d.id === removed));
  });

  test('needs the owner signed in', async () => {
    const { phone, phoneStore } = await conflictedWith((v) => void (v.assets[0].notes = 'a'), (v) => void (v.assets[1].notes = 'b'));
    phoneStore.close();
    await assert.rejects(phone.sync.mergePreview('demo'), (err: SyncError) => err.status === 409 && /Sign in/.test(err.message));
  });

  test('a different vault in Drive can\'t be merged', async () => {
    const pc = await pcWithSyncedDemo();
    await signIn(pc);
    const other = device();
    await other.profiles.create({ name: 'Demo', ownerPassphrase: 'someone-else-pass', familyPassphrase: 'someone-else-fam' }, buildDemoVault());
    google.editRemote(driveVault().id, await localVault(other));
    await pc.sync.sync('demo');
    await assert.rejects(pc.sync.mergePreview('demo'), (err: SyncError) => err.status === 409 && /different vault/.test(err.message));
  });
});

describe('when things go wrong', () => {
  test('no connection: the status says so, nothing changes, and the next sync catches up', async () => {
    const pc = await pcWithSyncedDemo();
    await rename(pc, 'Offline edit');
    google.fail(0, 1, '/drive/');
    const status = await pc.sync.sync('demo');
    assert.equal(status.state, 'error');
    assert.match(status.message, /Couldn't reach Google Drive/);
    assert.equal((await pc.sync.sync('demo')).state, 'synced');
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('Google having a bad moment (500, 503, 429) is reported as temporary', async () => {
    for (const status of [500, 503, 429]) {
      google.reset();
      const pc = await pcWithSyncedDemo();
      await rename(pc, `Edit ${status}`);
      google.fail(status, 1, '/upload/');
      const result = await pc.sync.sync('demo');
      assert.equal(result.state, 'error');
      assert.match(result.message, /having problems/);
      assert.equal((await pc.sync.sync('demo')).state, 'synced');
    }
  });

  test('403 (say, a full Drive) shows Google\'s reason', async () => {
    const pc = await pcWithSyncedDemo();
    await rename(pc, 'Quota');
    google.fail(403, 1, '/upload/');
    const result = await pc.sync.sync('demo');
    assert.match(result.message, /refused: Injected failure 403/);
  });

  test('an expired access token is renewed and the request tried again', async () => {
    const pc = await pcWithSyncedDemo();
    await rename(pc, 'After expiry');
    google.expireAccessTokens();
    assert.equal((await pc.sync.sync('demo')).state, 'synced');
    assert.equal(driveVault().content, await localVault(pc));
  });

  test('the Drive copy was deleted: this copy is uploaded again', async () => {
    const pc = await pcWithSyncedDemo();
    const old = driveVault().id;
    google.trash(old);
    assert.equal((await pc.sync.sync('demo')).state, 'synced');
    const fresh = google.files().find((f) => f.name === 'demo.kinfolio.json' && !f.trashed)!;
    assert.notEqual(fresh.id, old);
    assert.equal(fresh.content, await localVault(pc));
  });

  test('something that isn\'t a vault in Drive is refused and the local copy is kept', async () => {
    const pc = await pcWithSyncedDemo();
    const before = await localVault(pc);
    google.editRemote(driveVault().id, '{"not":"a vault"}');
    const status = await pc.sync.sync('demo');
    assert.equal(status.state, 'error');
    assert.match(status.message, /isn't an HeirFolder vault/);
    assert.equal(await localVault(pc), before);
  });

  test('signed out of Google: the profile says to connect again', async () => {
    const pc = await pcWithSyncedDemo();
    pc.account.signedIn = false;
    const status = await pc.sync.sync('demo');
    assert.equal(status.state, 'error');
    assert.match(status.message, /Connect Google Drive/);
  });
});

describe('stopping', () => {
  test('stop syncing a profile: it stays here and its Drive copy stays in Drive', async () => {
    const pc = await pcWithSyncedDemo();
    await pc.sync.disable('demo');
    assert.equal((await pc.sync.status('demo')).profile.state, 'off');
    assert.ok(await pc.storage.exists('demo.kinfolio.json'));
    assert.ok(driveVault());
    await rename(pc, 'Not synced');
    await pc.sync.sync('demo');
    assert.notEqual(driveVault().content, await localVault(pc));
  });

  test('a deleted profile stops syncing', async () => {
    const pc = await pcWithSyncedDemo();
    await pc.profiles.delete('demo', { ownerPassphrase: OWNER, confirmName: 'Demo' });
    assert.equal((await pc.sync.sync('demo')).state, 'off');
    assert.ok(driveVault(), 'the Drive copy is left alone');
  });

  test('disconnect signs out of Google and forgets every synced profile', async () => {
    const pc = await pcWithSyncedDemo();
    await pc.sync.disconnect();
    assert.equal(pc.account.disconnects, 1);
    const status = await pc.sync.status('demo');
    assert.equal(status.connected, false);
    assert.equal(status.profile.state, 'off');
  });

  test('remembers the account email once connected', async () => {
    const pc = await pcWithSyncedDemo();
    await pc.sync.connected();
    assert.equal((await pc.sync.status('demo')).account, FAKE_ACCOUNT);
  });
});

describe('family passphrases changed on another device', () => {
  const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };

  test('a family passphrase added on the PC reaches the phone without a conflict', async () => {
    const pc = await pcWithSyncedDemo();
    const phone = await phoneLinkedTo(pc);
    await (await signIn(pc)).addFamilyPassphrase(maria);
    await pc.sync.sync('demo');
    assert.equal((await phone.sync.sync('demo')).state, 'synced');
    assert.equal(await localVault(phone), await localVault(pc));
    assert.equal((await (await phone.profiles.store('demo'))!.signIn(maria.passphrase)).role, 'nextOfKin');
  });

  test('removing one on the PC re-locks the phone copy too, and signs the phone out', async () => {
    const pc = await pcWithSyncedDemo();
    const pcStore = await signIn(pc);
    const added = await pcStore.addFamilyPassphrase(maria);
    await pc.sync.sync('demo');
    const phone = await phoneLinkedTo(pc);
    const phoneStore = await signIn(phone);

    await pcStore.removeFamilyPassphrase(added.id);
    await pc.sync.sync('demo');
    assert.equal((await phone.sync.sync('demo')).state, 'synced');
    assert.equal(await localVault(phone), await localVault(pc));
    assert.throws(() => phoneStore.read(), /locked/);
    await assert.rejects(phoneStore.signIn(maria.passphrase), /did not match/);
    assert.equal((await phoneStore.signIn(DEMO_PASSPHRASES.nextOfKin)).role, 'nextOfKin');
  });
});
