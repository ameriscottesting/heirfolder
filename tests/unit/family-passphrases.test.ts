import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { openKeyring, openSlot, parseVaultFile, readPayload, WrongPassphraseError, type KdfParams, type VaultFile } from '../../src/core/crypto';
import { FamilyKeyError } from '../../src/core/family-keys';
import { buildDemoVault } from '../../src/core/demo-data';
import { nodeCrypto } from '../../src/server/node-crypto';
import { createVaultAt, vaultAt } from '../../src/server/vault-store';
import { GOLDEN_NODE_VAULT, GOLDEN_PASSPHRASES } from '../data/golden-vaults';

const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const pass = { owner: 'owner-passphrase-123', nextOfKin: 'family-passphrase-456' };
const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };
const sister = { name: 'Sister', passphrase: 'sister-passphrase-012' };

let n = 0;
const dir = mkdtempSync(join(tmpdir(), 'kinfolio-family-'));

async function ownerStore() {
  const path = join(dir, `vault-${n++}.json`);
  await createVaultAt(path, buildDemoVault(), pass, FAST);
  const store = vaultAt(path);
  const { token } = await store.signIn(pass.owner);
  return { path, store, token, file: () => JSON.parse(readFileSync(path, 'utf8')) as VaultFile };
}

async function rejectsWith(promise: Promise<unknown>, check: { status?: number; field?: string; message?: RegExp }) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof FamilyKeyError, `expected FamilyKeyError, got ${String(err)}`);
    if (check.status !== undefined) assert.equal(err.status, check.status);
    if (check.field !== undefined) assert.equal(err.field, check.field);
    if (check.message) assert.match(err.message, check.message);
    return true;
  });
}

describe('family passphrases', () => {
  test('a new vault is version 2, with one family passphrase called Family', async () => {
    const { store, file } = await ownerStore();
    assert.equal(file().version, 2);
    const [only, ...rest] = await store.familyPassphrases();
    assert.deepEqual(rest, []);
    assert.equal(only.name, 'Family');
    assert.equal(only.confirmed, true);
    assert.equal(typeof parseVaultFile(JSON.stringify(file())), 'object');
  });

  test('each person added gets a passphrase that opens the family view', async () => {
    const { store, path, file } = await ownerStore();
    const added = await store.addFamilyPassphrase(maria, new Date('2026-12-20T10:00:00Z'));
    assert.deepEqual(added, { id: added.id, name: 'Maria', addedAt: '2026-12-20T10:00:00.000Z', confirmed: true, sharedWith: null });
    assert.deepEqual((await store.familyPassphrases()).map((p) => p.name), ['Family', 'Maria']);
    const other = vaultAt(path);
    assert.equal((await other.signIn(maria.passphrase)).role, 'nextOfKin');
    assert.equal((await other.signIn(pass.nextOfKin)).role, 'nextOfKin');
    // Names are only in the owner's sealed keyring, never readable in the file.
    assert.ok(!readFileSync(path, 'utf8').includes('Maria'));
    assert.equal(typeof parseVaultFile(JSON.stringify(file())), 'object');
  });

  test('family members cannot open the keyring', async () => {
    const { store, file } = await ownerStore();
    await store.addFamilyPassphrase(maria);
    const { slotKey } = await openSlot(nodeCrypto, file(), maria.passphrase, { keepSlotKey: true });
    await assert.rejects(openKeyring(nodeCrypto, file(), slotKey!));
  });

  test('refuses a short, reused or unnamed passphrase, or a name already used', async () => {
    const { store } = await ownerStore();
    await rejectsWith(store.addFamilyPassphrase({ name: 'Maria', passphrase: 'short' }), { field: 'passphrase', message: /at least 12/ });
    await rejectsWith(store.addFamilyPassphrase({ name: 'Maria', passphrase: pass.owner }), { field: 'passphrase', message: /already opens/ });
    await rejectsWith(store.addFamilyPassphrase({ name: 'Maria', passphrase: pass.nextOfKin }), { field: 'passphrase', message: /already opens/ });
    await rejectsWith(store.addFamilyPassphrase({ name: '  ', passphrase: maria.passphrase }), { field: 'name' });
    await rejectsWith(store.addFamilyPassphrase({ name: 'family', passphrase: maria.passphrase }), { field: 'name', message: /already/ });
    assert.equal((await store.familyPassphrases()).length, 1);
  });

  test('holds up to 8 family passphrases', async () => {
    const { store } = await ownerStore();
    for (let i = 2; i <= 8; i++) await store.addFamilyPassphrase({ name: `Person ${i}`, passphrase: `person-${i}-passphrase` });
    await rejectsWith(store.addFamilyPassphrase({ name: 'One too many', passphrase: 'one-too-many-pass' }), { status: 409, message: /up to 8/ });
  });

  test('renaming keeps the passphrase working', async () => {
    const { store, path } = await ownerStore();
    const added = await store.addFamilyPassphrase(maria);
    assert.equal((await store.updateFamilyPassphrase(added.id, { name: 'Maria (wife)' })).name, 'Maria (wife)');
    assert.equal((await vaultAt(path).signIn(maria.passphrase)).role, 'nextOfKin');
    await rejectsWith(store.updateFamilyPassphrase(added.id, { name: 'Family' }), { field: 'name' });
    await rejectsWith(store.updateFamilyPassphrase('nobody', { name: 'X' }), { status: 404 });
  });

  test('removing one re-locks the vault: only that passphrase stops working', async () => {
    const { store, path, file } = await ownerStore();
    const m = await store.addFamilyPassphrase(maria);
    await store.addFamilyPassphrase(sister);
    const before = file();
    const oldKey = (await openSlot(nodeCrypto, before, maria.passphrase)).dataKey;

    await store.removeFamilyPassphrase(m.id);

    const after = file();
    assert.deepEqual((await store.familyPassphrases()).map((p) => p.name), ['Family', 'Sister']);
    await assert.rejects(vaultAt(path).signIn(maria.passphrase), WrongPassphraseError);
    for (const p of [pass.owner, pass.nextOfKin, sister.passphrase]) {
      const fresh = vaultAt(path);
      await fresh.signIn(p);
      assert.equal(fresh.read().settings.ownerName, buildDemoVault().settings.ownerName);
    }
    // The key Maria once unlocked doesn't open the new copy either.
    await assert.rejects(readPayload(nodeCrypto, after, oldKey));
    // The owner's slot keeps its salt (it's how sync knows it's the same vault).
    assert.equal(after.keySlots[0].salt, before.keySlots[0].salt);
    // The owner keeps working, and saves with the new key.
    await store.update((d) => void (d.settings.ownerName = 'After removal'));
    const check = vaultAt(path);
    await check.signIn(sister.passphrase);
    assert.equal(check.read().settings.ownerName, 'After removal');
  });

  test('signs out anyone in this vault who used the removed passphrase', async () => {
    const { store } = await ownerStore();
    const m = await store.addFamilyPassphrase(maria);
    const { token } = await store.signIn(maria.passphrase);
    const { token: familyToken } = await store.signIn(pass.nextOfKin);
    await store.removeFamilyPassphrase(m.id);
    assert.equal(store.touch(token), null);
    assert.equal(store.touch(familyToken), 'nextOfKin');
  });

  test('the last family passphrase cannot be removed', async () => {
    const { store } = await ownerStore();
    const [only] = await store.familyPassphrases();
    await rejectsWith(store.removeFamilyPassphrase(only.id), { status: 409, message: /at least one/ });
  });

  test('family passphrases are managed by the owner only', async () => {
    const { path } = await ownerStore();
    const family = vaultAt(path);
    await family.signIn(pass.nextOfKin);
    await assert.rejects(family.familyPassphrases(), /locked/);
    await assert.rejects(family.addFamilyPassphrase(maria), /locked/);
  });

  test('the owner key is forgotten when the owner signs out', async () => {
    const { store, token } = await ownerStore();
    await store.signIn(pass.nextOfKin);
    store.signOut(token);
    await assert.rejects(store.familyPassphrases(), /locked/);
  });

  test('who each passphrase is shared with is kept in the owner\'s keyring only', async () => {
    const { store, path } = await ownerStore();
    const m = await store.addFamilyPassphrase(maria);
    const share = { email: 'maria@example.com', permissionId: 'perm-123', sharedAt: '2026-12-20T10:00:00.000Z' };
    const info = await store.setFamilyShare(m.id, share);
    assert.deepEqual(info.sharedWith, { email: 'maria@example.com', sharedAt: '2026-12-20T10:00:00.000Z' });
    assert.deepEqual(await store.familyShare(m.id), share);
    assert.ok(!readFileSync(path, 'utf8').includes('maria@example.com'));
    // Survives a restart, and is forgotten with null.
    const reopened = vaultAt(path);
    await reopened.signIn(pass.owner);
    assert.deepEqual(await reopened.familyShare(m.id), share);
    assert.equal((await reopened.setFamilyShare(m.id, null)).sharedWith, null);
    assert.equal(await reopened.familyShare(m.id), null);
  });

  describe('a vault made before version 2', () => {
    async function legacy() {
      const path = join(dir, `legacy-${n++}.json`);
      writeFileSync(path, JSON.stringify(GOLDEN_NODE_VAULT));
      const store = vaultAt(path);
      await store.signIn(GOLDEN_PASSPHRASES.owner);
      return { path, store, file: () => JSON.parse(readFileSync(path, 'utf8')) as VaultFile };
    }

    test('its family passphrase is listed, waiting to be confirmed', async () => {
      const { store } = await legacy();
      assert.deepEqual(await store.familyPassphrases(), [{ id: 'family', name: 'Family passphrase', addedAt: null, confirmed: false, sharedWith: null }]);
    });

    test('adding someone upgrades it, and the old passphrase still works', async () => {
      const { store, path, file } = await legacy();
      await store.addFamilyPassphrase(maria);
      assert.equal(file().version, 2);
      assert.deepEqual(file().keySlots.slice(0, 2).map((s) => s.id), ['owner', 'family']);
      assert.equal((await vaultAt(path).signIn(GOLDEN_PASSPHRASES.nextOfKin)).role, 'nextOfKin');
      assert.equal(typeof parseVaultFile(JSON.stringify(file())), 'object');
    });

    test('removing anyone waits until the old passphrase is confirmed', async () => {
      const { store, path } = await legacy();
      const m = await store.addFamilyPassphrase(maria);
      await rejectsWith(store.removeFamilyPassphrase(m.id), { status: 409, message: /Confirm/ });
      await rejectsWith(store.updateFamilyPassphrase('family', { name: 'Old family' }), { field: 'passphrase' });
      await rejectsWith(store.updateFamilyPassphrase('family', { name: 'Old family', passphrase: 'not-the-right-one' }), { field: 'passphrase', message: /not this/ });
      const confirmed = await store.updateFamilyPassphrase('family', { name: 'Old family', passphrase: GOLDEN_PASSPHRASES.nextOfKin });
      assert.equal(confirmed.confirmed, true);
      await rejectsWith(store.setFamilyShare(m.id, null).then(() => store.removeFamilyPassphrase('nobody')), { status: 404 });
      await store.removeFamilyPassphrase(m.id);
      assert.equal((await vaultAt(path).signIn(GOLDEN_PASSPHRASES.nextOfKin)).role, 'nextOfKin');
      await assert.rejects(vaultAt(path).signIn(maria.passphrase), WrongPassphraseError);
    });
  });
});
