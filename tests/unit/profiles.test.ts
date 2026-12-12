import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { openSlot, readPayload, type KdfParams, type VaultFile } from '../../src/server/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/server/demo-data';
import { buildEmptyVault, PLACEHOLDER_RATES_DATE } from '../../src/server/empty-vault';
import {
  LEGACY_VAULT_FILE,
  ProfileRegistry,
  ProfileValidationError,
  REGISTRY_FILE,
  TooManyProfilesError,
} from '../../src/server/profiles';
import { VaultStore } from '../../src/server/vault-store';
import { initials, profileSlug, validateNewProfile } from '../../src/shared/profiles';

// A cheap key-derivation setting keeps unit tests fast. Real vaults use the strong default.
const FAST: KdfParams = { name: 'scrypt', N: 1024, r: 8, p: 1 };
const tempDir = () => mkdtempSync(join(tmpdir(), 'kinfolio-profiles-'));
const registry = (dir = tempDir(), maxProfiles?: number) => new ProfileRegistry(dir, { kdf: FAST, maxProfiles });

const eric = { name: 'Eric Ouellette', ownerPassphrase: 'eric-owner-passphrase', familyPassphrase: 'eric-family-passphrase' };
const create = (r: ProfileRegistry, input = eric) => r.create(input, buildEmptyVault(input.name.trim()));

describe('profile ids', () => {
  const cases: [string, string][] = [
    ['Eric Ouellette', 'eric-ouellette'],
    ['Demo', 'demo'],
    ['José Núñez-García', 'jose-nunez-garcia'],
    ['  Mum & Dad  ', 'mum-dad'],
    ['../../etc/passwd', 'etc-passwd'],
    ['李小龙', 'profile'],
    ['!!!', 'profile'],
    ['A'.repeat(80), 'a'.repeat(40)],
  ];
  for (const [name, expected] of cases) {
    test(`"${name.slice(0, 20)}" becomes "${expected.slice(0, 20)}"`, () => assert.equal(profileSlug(name), expected));
  }

  test('a taken id gets a number', () => {
    assert.equal(profileSlug('Demo', ['demo']), 'demo-2');
    assert.equal(profileSlug('Demo', ['demo', 'demo-2']), 'demo-3');
  });
});

describe('profile initials', () => {
  for (const [name, expected] of [['Eric Ouellette', 'EO'], ['Demo', 'D'], ['ana maría de la cruz', 'AC'], ['  ', '']]) {
    test(`"${name}" -> "${expected}"`, () => assert.equal(initials(name), expected));
  }
});

describe('new profile validation', () => {
  const valid = { name: 'Sam', ownerPassphrase: 'owner-passphrase-1', familyPassphrase: 'family-passphrase-1' };
  const cases: [string, Record<string, unknown>, string, RegExp][] = [
    ['an empty name', { name: '   ' }, 'name', /Enter a name/],
    ['a name over 60 characters', { name: 'x'.repeat(61) }, 'name', /60 characters/],
    ['control characters in the name', { name: 'Sam\u0000' }, 'name', /not allowed/],
    ['a name already in use, in any case', { name: 'DEMO' }, 'name', /already a profile/],
    ['a short owner passphrase', { ownerPassphrase: 'short' }, 'ownerPassphrase', /at least 12/],
    ['a missing family passphrase', { familyPassphrase: undefined }, 'familyPassphrase', /at least 12/],
    ['the same passphrase twice', { familyPassphrase: valid.ownerPassphrase }, 'familyPassphrase', /different/],
    ['a passphrase that is not text', { ownerPassphrase: 123456789012345 }, 'ownerPassphrase', /at least 12/],
  ];
  for (const [label, override, field, message] of cases) {
    test(`rejects ${label}`, () => {
      const errors = validateNewProfile({ ...valid, ...override }, ['Demo']);
      assert.match(errors[field] ?? '', message);
    });
  }

  test('accepts a valid profile, with exactly 12-character passphrases and a 60-character name', () => {
    assert.deepEqual(validateNewProfile({ name: 'x'.repeat(60), ownerPassphrase: 'a'.repeat(12), familyPassphrase: 'b'.repeat(12) }, ['Demo']), {});
  });
});

describe('profile registry', () => {
  test('an empty data folder has no profiles', () => {
    assert.deepEqual(registry().list(), []);
  });

  test('creating a profile writes an encrypted vault and lists it by name only', () => {
    const dir = tempDir();
    const r = registry(dir);
    assert.deepEqual(create(r), { id: 'eric-ouellette', name: 'Eric Ouellette' });
    assert.deepEqual(r.list(), [{ id: 'eric-ouellette', name: 'Eric Ouellette' }]);

    const raw = readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8');
    assert.ok(!raw.includes('Eric'), 'the vault file has no plaintext');
    assert.ok(!raw.includes(eric.ownerPassphrase));
    const registryRaw = readFileSync(join(dir, REGISTRY_FILE), 'utf8');
    assert.ok(!registryRaw.includes(eric.ownerPassphrase) && !registryRaw.includes(eric.familyPassphrase));
  });

  test("the new vault opens with that profile's passphrases, with the right roles", () => {
    const dir = tempDir();
    create(registry(dir));
    const file = JSON.parse(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8')) as VaultFile;
    const owner = openSlot(file, eric.ownerPassphrase);
    assert.equal(owner.role, 'owner');
    assert.equal(openSlot(file, eric.familyPassphrase).role, 'nextOfKin');
    const data = JSON.parse(readPayload(file, owner.dataKey));
    assert.equal(data.settings.ownerName, 'Eric Ouellette');
    assert.equal(data.assets.length, 0);
    assert.equal(data.rates.asOf, PLACEHOLDER_RATES_DATE);
  });

  test('a profile added by another process shows up without a restart', () => {
    const dir = tempDir();
    const server = registry(dir);
    assert.equal(server.list().length, 0);
    create(registry(dir)); // e.g. npm run vault:new
    assert.deepEqual(server.list().map((p) => p.name), ['Eric Ouellette']);
  });

  test('duplicate names are refused, whatever the case', () => {
    const r = registry();
    create(r);
    assert.throws(() => create(r, { ...eric, name: 'eric ouellette' }), (err) => {
      assert.ok(err instanceof ProfileValidationError);
      assert.match(err.fields.name, /already a profile/);
      return true;
    });
  });

  test('names that make the same id get distinct files', () => {
    const r = registry();
    create(r, { ...eric, name: 'Mum & Dad' });
    assert.equal(create(r, { ...eric, name: 'Mum + Dad' }).id, 'mum-dad-2');
  });

  test('an existing vault file on disk is never overwritten', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'left here by hand');
    assert.equal(create(registry(dir)).id, 'eric-ouellette-2');
    assert.equal(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8'), 'left here by hand');
  });

  test('stops at the profile limit', () => {
    const r = registry(tempDir(), 1);
    create(r);
    assert.throws(() => create(r, { ...eric, name: 'Second' }), TooManyProfilesError);
  });

  test('entries pointing outside the data folder are ignored', () => {
    const dir = tempDir();
    writeFileSync(join(dir, REGISTRY_FILE), JSON.stringify({
      version: 1,
      profiles: [
        { id: 'ok', name: 'OK', file: 'ok.kinfolio.json' },
        { id: 'escape', name: 'Escape', file: '../outside.kinfolio.json' },
        { id: '../bad', name: 'Bad id', file: 'bad.kinfolio.json' },
        { id: 'abs', name: 'Absolute', file: '/etc/passwd' },
      ],
    }));
    assert.deepEqual(registry(dir).list().map((p) => p.id), ['ok']);
  });

  test('sessions belong to one profile only', () => {
    const r = registry();
    r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    create(r);
    assert.throws(() => r.store('eric-ouellette')!.signIn(DEMO_PASSPHRASES.owner));
    const { token } = r.store('demo')!.signIn(DEMO_PASSPHRASES.nextOfKin);
    assert.deepEqual(
      { ...r.findSession(token), store: undefined },
      { profileId: 'demo', role: 'nextOfKin', store: undefined },
    );
    assert.equal(r.findSession('made-up-token'), null);
    r.signOut(token);
    assert.equal(r.findSession(token), null);
  });

  test('an unknown profile has no store', () => {
    assert.equal(registry().store('nobody'), undefined);
  });
});

describe('the demo profile', () => {
  test('is listed first and keeps other profiles when it is reset', () => {
    const dir = tempDir();
    const r = registry(dir);
    create(r);
    r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.deepEqual(r.list().map((p) => p.name), ['Demo', 'Eric Ouellette']);

    // Resetting again: still one demo tile, Eric's profile untouched.
    const before = readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8');
    r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.deepEqual(r.list().map((p) => p.name), ['Demo', 'Eric Ouellette']);
    assert.equal(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8'), before);
  });
});

describe('a vault from before profiles existed', () => {
  test('is adopted as "Demo" when the demo passphrase opens it', () => {
    const dir = tempDir();
    VaultStore.create(join(dir, LEGACY_VAULT_FILE), buildDemoVault(), DEMO_PASSPHRASES, FAST);
    const r = registry(dir);
    assert.deepEqual(r.list(), [{ id: 'demo', name: 'Demo' }]);
    assert.ok(existsSync(join(dir, LEGACY_VAULT_FILE)), 'the file stays where it was');
    assert.equal(r.store('demo')!.signIn(DEMO_PASSPHRASES.owner).role, 'owner');
  });

  test('is adopted under a neutral name otherwise, and never renamed or moved', () => {
    const dir = tempDir();
    VaultStore.create(join(dir, LEGACY_VAULT_FILE), buildEmptyVault('Someone'), {
      owner: 'their-own-passphrase', nextOfKin: 'their-family-passphrase',
    }, FAST);
    assert.deepEqual(registry(dir).list(), [{ id: 'my-vault', name: 'My vault' }]);
    assert.ok(existsSync(join(dir, LEGACY_VAULT_FILE)));
  });
});
