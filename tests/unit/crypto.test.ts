import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { createVaultFile, openSlot, readPayload, WrongPassphraseError, type KdfParams } from '../../src/server/crypto';
import { buildDemoVault } from '../../src/core/demo-data';
import { createVaultAt, vaultAt } from '../../src/server/vault-store';

// A cheap key-derivation setting keeps unit tests fast. Real vaults use the strong default.
const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const pass = { owner: 'owner-passphrase-123', nextOfKin: 'family-passphrase-456' };

describe('vault encryption', async () => {
  const secret = JSON.stringify({ hello: 'mundo', amount: 650_000_000_00 });
  const { file } = await createVaultFile(secret, pass, FAST);

  test('the file contains no plaintext', () => {
    const raw = JSON.stringify(file);
    assert.ok(!raw.includes('mundo'));
    assert.ok(!raw.includes(pass.owner));
  });

  test('each passphrase opens its own role and the same data', async () => {
    const owner = await openSlot(file, pass.owner);
    const family = await openSlot(file, pass.nextOfKin);
    assert.equal(owner.role, 'owner');
    assert.equal(family.role, 'nextOfKin');
    assert.equal(await readPayload(file, owner.dataKey), secret);
    assert.equal(await readPayload(file, family.dataKey), secret);
  });

  test('a wrong passphrase fails', async () => {
    await assert.rejects(openSlot(file, 'owner-passphrase-124'), WrongPassphraseError);
  });

  test('unicode passphrases are normalised (é typed two ways)', async () => {
    const { file: f } = await createVaultFile('x', { owner: 'contraseña-café-1', nextOfKin: 'another-passphrase' }, FAST);
    assert.equal((await openSlot(f, 'contraseña-café-1')).role, 'owner');
  });

  test('tampering with the data is detected', async () => {
    const { dataKey } = await openSlot(file, pass.owner);
    const bytes = Buffer.from(file.payload.ciphertext, 'base64');
    bytes[0] ^= 0xff;
    const tampered = { ...file, payload: { ...file.payload, ciphertext: bytes.toString('base64') } };
    await assert.rejects(readPayload(tampered, dataKey));
  });

  test('swapping key slots does not grant the owner role', async () => {
    // Relabelling the family slot as "owner" must not work: the role is bound into the encryption.
    const swapped = { ...file, keySlots: file.keySlots.map((s) => ({ ...s, role: s.role === 'owner' ? 'nextOfKin' as const : 'owner' as const })) };
    await assert.rejects(openSlot(swapped, pass.nextOfKin), WrongPassphraseError);
  });

  test('passphrases must be long enough and different', async () => {
    await assert.rejects(createVaultFile('x', { owner: 'short', nextOfKin: 'long-enough-passphrase' }, FAST), /at least 12/);
    await assert.rejects(createVaultFile('x', { owner: 'same-passphrase-1', nextOfKin: 'same-passphrase-1' }, FAST), /different/);
  });
});

describe('VaultStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinfolio-'));

  test('changes are persisted encrypted and survive a restart', async () => {
    const path = join(dir, 'vault.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const store = vaultAt(path);
    const { token } = await store.signIn(pass.owner);
    await store.update((d) => void (d.settings.ownerName = 'Renamed Owner'));
    assert.ok(!readFileSync(path, 'utf8').includes('Renamed Owner'));
    store.signOut(token);

    const reopened = vaultAt(path);
    await reopened.signIn(pass.nextOfKin);
    assert.equal(reopened.read().settings.ownerName, 'Renamed Owner');
  });

  test('data is dropped from memory when the last person signs out', async () => {
    const path = join(dir, 'vault2.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const store = vaultAt(path);
    const a = await store.signIn(pass.owner);
    const b = await store.signIn(pass.nextOfKin);
    store.signOut(a.token);
    assert.doesNotThrow(() => store.read());
    store.signOut(b.token);
    assert.throws(() => store.read(), /locked/);
  });

  test('idle sessions expire', async () => {
    const path = join(dir, 'vault3.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const store = vaultAt(path, 20);
    const { token } = await store.signIn(pass.owner);
    assert.equal(store.touch(token), 'owner');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.touch(token), null);
  });

  test('a failed update leaves the vault unchanged', async () => {
    const path = join(dir, 'vault4.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const store = vaultAt(path);
    await store.signIn(pass.owner);
    const before = readFileSync(path, 'utf8');
    await assert.rejects(store.update((d) => {
      d.assets = [];
      throw new Error('boom');
    }));
    assert.equal(store.read().assets.length, 8);
    assert.equal(readFileSync(path, 'utf8'), before);
  });

  test('a corrupted vault file is refused rather than half-read', async () => {
    const path = join(dir, 'vault5.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.payload.tag = Buffer.alloc(16).toString('base64');
    writeFileSync(path, JSON.stringify(file));
    await assert.rejects(vaultAt(path).signIn(pass.owner));
  });

  test('quick edits in a row are all kept, in order', async () => {
    const path = join(dir, 'vault6.json');
    await createVaultAt(path, buildDemoVault(), pass, FAST);
    const store = vaultAt(path);
    await store.signIn(pass.owner);
    // Started together, without waiting: each change must see the one before it.
    await Promise.all(['A', 'B', 'C'].map((name) => store.update((d) => void (d.settings.ownerName += name))));
    assert.match(store.read().settings.ownerName, /ABC$/);

    const reopened = vaultAt(path);
    await reopened.signIn(pass.owner);
    assert.match(reopened.read().settings.ownerName, /ABC$/);
  });
});
