import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { createVaultFile, openSlot, readPayload, WrongPassphraseError, type KdfParams } from '../../src/server/crypto';
import { buildDemoVault } from '../../src/server/demo-data';
import { VaultStore } from '../../src/server/vault-store';

// A cheap key-derivation setting keeps unit tests fast. Real vaults use the strong default.
const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const pass = { owner: 'owner-passphrase-123', nextOfKin: 'family-passphrase-456' };

describe('vault encryption', () => {
  const secret = JSON.stringify({ hello: 'mundo', amount: 650_000_000_00 });
  const { file } = createVaultFile(secret, pass, FAST);

  test('the file contains no plaintext', () => {
    const raw = JSON.stringify(file);
    assert.ok(!raw.includes('mundo'));
    assert.ok(!raw.includes(pass.owner));
  });

  test('each passphrase opens its own role and the same data', () => {
    const owner = openSlot(file, pass.owner);
    const family = openSlot(file, pass.nextOfKin);
    assert.equal(owner.role, 'owner');
    assert.equal(family.role, 'nextOfKin');
    assert.equal(readPayload(file, owner.dataKey), secret);
    assert.equal(readPayload(file, family.dataKey), secret);
  });

  test('a wrong passphrase fails', () => {
    assert.throws(() => openSlot(file, 'owner-passphrase-124'), WrongPassphraseError);
  });

  test('unicode passphrases are normalised (é typed two ways)', () => {
    const { file: f } = createVaultFile('x', { owner: 'contraseña-café-1', nextOfKin: 'another-passphrase' }, FAST);
    assert.equal(openSlot(f, 'contraseña-café-1').role, 'owner');
  });

  test('tampering with the data is detected', () => {
    const { dataKey } = openSlot(file, pass.owner);
    const bytes = Buffer.from(file.payload.ciphertext, 'base64');
    bytes[0] ^= 0xff;
    const tampered = { ...file, payload: { ...file.payload, ciphertext: bytes.toString('base64') } };
    assert.throws(() => readPayload(tampered, dataKey));
  });

  test('swapping key slots does not grant the owner role', () => {
    // Relabelling the family slot as "owner" must not work: the role is bound into the encryption.
    const swapped = { ...file, keySlots: file.keySlots.map((s) => ({ ...s, role: s.role === 'owner' ? 'nextOfKin' as const : 'owner' as const })) };
    assert.throws(() => openSlot(swapped, pass.nextOfKin), WrongPassphraseError);
  });

  test('passphrases must be long enough and different', () => {
    assert.throws(() => createVaultFile('x', { owner: 'short', nextOfKin: 'long-enough-passphrase' }, FAST), /at least 12/);
    assert.throws(() => createVaultFile('x', { owner: 'same-passphrase-1', nextOfKin: 'same-passphrase-1' }, FAST), /different/);
  });
});

describe('VaultStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kinfolio-'));

  test('changes are persisted encrypted and survive a restart', () => {
    const path = join(dir, 'vault.json');
    VaultStore.create(path, buildDemoVault(), pass, FAST);
    const store = new VaultStore(path);
    const { token } = store.signIn(pass.owner);
    store.update((d) => void (d.settings.ownerName = 'Renamed Owner'));
    assert.ok(!readFileSync(path, 'utf8').includes('Renamed Owner'));
    store.signOut(token);

    const reopened = new VaultStore(path);
    reopened.signIn(pass.nextOfKin);
    assert.equal(reopened.read().settings.ownerName, 'Renamed Owner');
  });

  test('data is dropped from memory when the last person signs out', () => {
    const path = join(dir, 'vault2.json');
    VaultStore.create(path, buildDemoVault(), pass, FAST);
    const store = new VaultStore(path);
    const a = store.signIn(pass.owner);
    const b = store.signIn(pass.nextOfKin);
    store.signOut(a.token);
    assert.doesNotThrow(() => store.read());
    store.signOut(b.token);
    assert.throws(() => store.read(), /locked/);
  });

  test('idle sessions expire', async () => {
    const path = join(dir, 'vault3.json');
    VaultStore.create(path, buildDemoVault(), pass, FAST);
    const store = new VaultStore(path, 20);
    const { token } = store.signIn(pass.owner);
    assert.equal(store.touch(token), 'owner');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.touch(token), null);
  });

  test('a failed update leaves the vault unchanged', () => {
    const path = join(dir, 'vault4.json');
    VaultStore.create(path, buildDemoVault(), pass, FAST);
    const store = new VaultStore(path);
    store.signIn(pass.owner);
    const before = readFileSync(path, 'utf8');
    assert.throws(() => store.update((d) => {
      d.assets = [];
      throw new Error('boom');
    }));
    assert.equal(store.read().assets.length, 8);
    assert.equal(readFileSync(path, 'utf8'), before);
  });

  test('a corrupted vault file is refused rather than half-read', () => {
    const path = join(dir, 'vault5.json');
    VaultStore.create(path, buildDemoVault(), pass, FAST);
    const file = JSON.parse(readFileSync(path, 'utf8'));
    file.payload.tag = Buffer.alloc(16).toString('base64');
    writeFileSync(path, JSON.stringify(file));
    assert.throws(() => new VaultStore(path).signIn(pass.owner));
  });
});
