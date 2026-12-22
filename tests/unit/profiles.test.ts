import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { openSlot, readPayload, type KdfParams, type VaultFile } from '../../src/server/crypto';
import { buildDemoVault, DEMO_PASSPHRASES } from '../../src/core/demo-data';
import { buildEmptyVault, PLACEHOLDER_RATES_DATE } from '../../src/core/empty-vault';
import {
  LEGACY_VAULT_FILE,
  ProfileNotFoundError,
  ProfileRegistry,
  ProfileValidationError,
  REGISTRY_FILE,
  TooManyProfilesError,
} from '../../src/server/profiles';
import { createVaultAt } from '../../src/server/vault-store';
import { confirmsName, initials, profileSlug, validateNewProfile, validateProfileName } from '../../src/shared/profiles';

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
  test('an empty data folder has no profiles', async () => {
    assert.deepEqual((await registry().list()), []);
  });

  test('creating a profile writes an encrypted vault and lists it by name only', async () => {
    const dir = tempDir();
    const r = registry(dir);
    assert.deepEqual(await create(r), { id: 'eric-ouellette', name: 'Eric Ouellette' });
    assert.deepEqual((await r.list()), [{ id: 'eric-ouellette', name: 'Eric Ouellette' }]);

    const raw = readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8');
    assert.ok(!raw.includes('Eric'), 'the vault file has no plaintext');
    assert.ok(!raw.includes(eric.ownerPassphrase));
    const registryRaw = readFileSync(join(dir, REGISTRY_FILE), 'utf8');
    assert.ok(!registryRaw.includes(eric.ownerPassphrase) && !registryRaw.includes(eric.familyPassphrase));
  });

  test("the new vault opens with that profile's passphrases, with the right roles", async () => {
    const dir = tempDir();
    await create(registry(dir));
    const file = JSON.parse(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8')) as VaultFile;
    const owner = await openSlot(file, eric.ownerPassphrase);
    assert.equal(owner.role, 'owner');
    assert.equal((await openSlot(file, eric.familyPassphrase)).role, 'nextOfKin');
    const data = JSON.parse(await readPayload(file, owner.dataKey));
    assert.equal(data.settings.ownerName, 'Eric Ouellette');
    assert.equal(data.assets.length, 0);
    assert.equal(data.rates.asOf, PLACEHOLDER_RATES_DATE);
    // No made-up rates: the currencies you use get real ones on sign-in or in Settings.
    assert.deepEqual(data.rates.usdTo, { USD: '1' });
  });

  test('a profile added by another process shows up without a restart', async () => {
    const dir = tempDir();
    const server = registry(dir);
    assert.equal((await server.list()).length, 0);
    await create(registry(dir)); // e.g. npm run vault:new
    assert.deepEqual((await server.list()).map((p) => p.name), ['Eric Ouellette']);
  });

  test('duplicate names are refused, whatever the case', async () => {
    const r = registry();
    await create(r);
    await assert.rejects(async () => create(r, { ...eric, name: 'eric ouellette' }), (err) => {
      assert.ok(err instanceof ProfileValidationError);
      assert.match(err.fields.name, /already a profile/);
      return true;
    });
  });

  test('names that make the same id get distinct files', async () => {
    const r = registry();
    await create(r, { ...eric, name: 'Mum & Dad' });
    assert.equal((await create(r, { ...eric, name: 'Mum + Dad' })).id, 'mum-dad-2');
  });

  test('an existing vault file on disk is never overwritten', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'left here by hand');
    assert.equal((await create(registry(dir))).id, 'eric-ouellette-2');
    assert.equal(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8'), 'left here by hand');
  });

  test('stops at the profile limit', async () => {
    const r = registry(tempDir(), 1);
    await create(r);
    await assert.rejects(async () => create(r, { ...eric, name: 'Second' }), TooManyProfilesError);
  });

  test('entries pointing outside the data folder are ignored', async () => {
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
    assert.deepEqual((await registry(dir).list()).map((p) => p.id), ['ok']);
  });

  test('sessions belong to one profile only', async () => {
    const r = registry();
    await r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    await create(r);
    await assert.rejects(async () => (await r.store('eric-ouellette'))!.signIn(DEMO_PASSPHRASES.owner));
    const { token } = (await (await r.store('demo'))!.signIn(DEMO_PASSPHRASES.nextOfKin));
    assert.deepEqual(
      { ...r.findSession(token), store: undefined },
      { profileId: 'demo', role: 'nextOfKin', store: undefined },
    );
    assert.equal(r.findSession('made-up-token'), null);
    r.signOut(token);
    assert.equal(r.findSession(token), null);
  });

  test('an unknown profile has no store', async () => {
    assert.equal(await registry().store('nobody'), undefined);
  });
});

describe('the demo profile', () => {
  test('is listed first and keeps other profiles when it is reset', async () => {
    const dir = tempDir();
    const r = registry(dir);
    await create(r);
    await r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.deepEqual((await r.list()).map((p) => p.name), ['Demo', 'Eric Ouellette']);

    // Resetting again: still one demo tile, Eric's profile untouched.
    const before = readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8');
    await r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.deepEqual((await r.list()).map((p) => p.name), ['Demo', 'Eric Ouellette']);
    assert.equal(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8'), before);
  });
});

describe('a vault from before profiles existed', () => {
  test('is adopted as "Demo" when the demo passphrase opens it', async () => {
    const dir = tempDir();
    await createVaultAt(join(dir, LEGACY_VAULT_FILE), buildDemoVault(), DEMO_PASSPHRASES, FAST);
    const r = registry(dir);
    assert.deepEqual((await r.list()), [{ id: 'demo', name: 'Demo' }]);
    assert.ok(existsSync(join(dir, LEGACY_VAULT_FILE)), 'the file stays where it was');
    assert.equal((await (await r.store('demo'))!.signIn(DEMO_PASSPHRASES.owner)).role, 'owner');
  });

  test('is adopted under a neutral name otherwise, and never renamed or moved', async () => {
    const dir = tempDir();
    await createVaultAt(join(dir, LEGACY_VAULT_FILE), buildEmptyVault('Someone'), {
      owner: 'their-own-passphrase', nextOfKin: 'their-family-passphrase',
    }, FAST);
    assert.deepEqual((await registry(dir).list()), [{ id: 'my-vault', name: 'My vault' }]);
    assert.ok(existsSync(join(dir, LEGACY_VAULT_FILE)));
  });
});

/** Asserts that a call rejects with ProfileValidationError with exactly these fields, matching these messages. */
async function rejectsFields(promise: Promise<unknown>, expected: Record<string, RegExp>): Promise<void> {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof ProfileValidationError, String(err));
    assert.deepEqual(Object.keys(err.fields).sort(), Object.keys(expected).sort());
    for (const [field, message] of Object.entries(expected)) assert.match(err.fields[field], message);
    return true;
  });
}

describe('profile name rules', () => {
  test('the same rules as a new profile, ignoring the profile itself', async () => {
    assert.equal(validateProfileName('  Sam  ', ['Demo']), null);
    assert.match(validateProfileName('', []) ?? '', /Enter a name/);
    assert.match(validateProfileName('x'.repeat(61), []) ?? '', /60 characters/);
    assert.match(validateProfileName('Sa\nm', []) ?? '', /not allowed/);
    assert.match(validateProfileName('demo', ['Demo']) ?? '', /already a profile/);
    assert.match(validateProfileName(42, []) ?? '', /Enter a name/);
  });

  const confirmCases: [unknown, boolean][] = [
    ['Eric Ouellette', true],
    ['  eric ouellette ', true],
    ['Eric', false],
    ['Eric  Ouellette', false],
    ['', false],
    [undefined, false],
    [['Eric Ouellette'], false],
  ];
  for (const [typed, ok] of confirmCases) {
    test(`typing ${JSON.stringify(typed)} ${ok ? 'confirms' : 'does not confirm'} "Eric Ouellette"`, async () => {
      assert.equal(confirmsName(typed, 'Eric Ouellette'), ok);
    });
  }
});

describe('renaming a profile', () => {
  test('changes the name on the tile, and nothing else', async () => {
    const dir = tempDir();
    const r = registry(dir);
    await create(r);
    const before = readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8');
    assert.deepEqual(await r.rename('eric-ouellette', '  Eric O.  '), { id: 'eric-ouellette', name: 'Eric O.' });
    assert.deepEqual((await r.list()), [{ id: 'eric-ouellette', name: 'Eric O.' }]);
    assert.equal(readFileSync(join(dir, 'eric-ouellette.kinfolio.json'), 'utf8'), before, 'the vault is untouched');
    assert.deepEqual(readdirSync(dir).sort(), ['eric-ouellette.kinfolio.json', REGISTRY_FILE]);
  });

  test('sessions carry on through a rename', async () => {
    const r = registry();
    await create(r);
    const { token } = (await (await r.store('eric-ouellette'))!.signIn(eric.ownerPassphrase));
    await r.rename('eric-ouellette', 'Eric O.');
    assert.equal(r.findSession(token)?.role, 'owner');
  });

  test("can change only the case of its own name, but not take another profile's", async () => {
    const r = registry();
    await create(r);
    await r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    assert.equal((await r.rename('eric-ouellette', 'ERIC OUELLETTE')).name, 'ERIC OUELLETTE');
    await rejectsFields(r.rename('eric-ouellette', 'demo'), { name: /already a profile/ });
    await rejectsFields(r.rename('eric-ouellette', ' '), { name: /Enter a name/ });
  });

  test('an unknown profile is not found', async () => {
    await assert.rejects(async () => registry().rename('nobody', 'Sam'), ProfileNotFoundError);
  });
});

describe('deleting a profile', () => {
  const setUp = async () => {
    const dir = tempDir();
    const r = registry(dir);
    await r.writeDemo(buildDemoVault(), DEMO_PASSPHRASES);
    await create(r);
    return { dir, r };
  };
  const confirm = { ownerPassphrase: eric.ownerPassphrase, confirmName: 'Eric Ouellette' };

  test('removes the tile and the vault file, and leaves other profiles alone', async () => {
    const { dir, r } = await setUp();
    const demoBefore = readFileSync(join(dir, 'demo.kinfolio.json'), 'utf8');
    await r.delete('eric-ouellette', confirm);
    assert.deepEqual((await r.list()), [{ id: 'demo', name: 'Demo' }]);
    assert.equal(existsSync(join(dir, 'eric-ouellette.kinfolio.json')), false);
    assert.equal(readFileSync(join(dir, 'demo.kinfolio.json'), 'utf8'), demoBefore);
    assert.equal(await r.store('eric-ouellette'), undefined);
  });

  test('ends every session on it, owner and family alike', async () => {
    const { r } = await setUp();
    const store = (await r.store('eric-ouellette'))!;
    const owner = (await store.signIn(eric.ownerPassphrase)).token;
    const family = (await store.signIn(eric.familyPassphrase)).token;
    const demo = (await (await r.store('demo'))!.signIn(DEMO_PASSPHRASES.owner)).token;
    await r.delete('eric-ouellette', confirm);
    assert.equal(r.findSession(owner), null);
    assert.equal(r.findSession(family), null);
    assert.equal(r.findSession(demo)?.profileId, 'demo', "other profiles' sessions are untouched");
    assert.throws(() => store.read(), /locked/, 'the decrypted data is gone from memory');
  });

  const refused: [string, Record<string, unknown>, Record<string, RegExp>][] = [
    ['the family passphrase', { ...confirm, ownerPassphrase: eric.familyPassphrase }, { ownerPassphrase: /Only the owner/ }],
    ['a wrong passphrase', { ...confirm, ownerPassphrase: 'not-the-passphrase' }, { ownerPassphrase: /not correct/ }],
    ["another profile's owner passphrase", { ...confirm, ownerPassphrase: DEMO_PASSPHRASES.owner }, { ownerPassphrase: /not correct/ }],
    ['no passphrase', { confirmName: 'Eric Ouellette' }, { ownerPassphrase: /Enter your passphrase/ }],
    ['a passphrase that is not text', { ...confirm, ownerPassphrase: 123 }, { ownerPassphrase: /Enter your passphrase/ }],
    ['the wrong name', { ...confirm, confirmName: 'Demo' }, { confirmName: /Type Eric Ouellette/ }],
    ['no name', { ownerPassphrase: eric.ownerPassphrase }, { confirmName: /Type Eric Ouellette/ }],
    ['nothing at all', {}, { confirmName: /Type/, ownerPassphrase: /Enter/ }],
  ];
  for (const [label, input, fields] of refused) {
    test(`is refused with ${label}, and nothing is deleted`, async () => {
      const { dir, r } = await setUp();
      await rejectsFields(r.delete('eric-ouellette', input), fields);
      assert.ok(existsSync(join(dir, 'eric-ouellette.kinfolio.json')));
      assert.equal((await r.list()).length, 2);
    });
  }

  test('an unknown profile is not found', async () => {
    await assert.rejects(async () => registry().delete('nobody', confirm), ProfileNotFoundError);
  });

  test('deleting the last profile leaves an empty list, not the legacy vault coming back', async () => {
    const dir = tempDir();
    await createVaultAt(join(dir, LEGACY_VAULT_FILE), buildDemoVault(), DEMO_PASSPHRASES, FAST);
    const r = registry(dir);
    await r.delete('demo', { ownerPassphrase: DEMO_PASSPHRASES.owner, confirmName: 'demo' });
    assert.deepEqual((await r.list()), []);
    assert.equal(existsSync(join(dir, LEGACY_VAULT_FILE)), false);
    assert.deepEqual((await registry(dir).list()), [], 'still empty after a restart');
  });

  test('a deleted name can be used again', async () => {
    const { r } = await setUp();
    await r.delete('eric-ouellette', confirm);
    assert.equal((await create(r)).id, 'eric-ouellette');
  });
});

describe('opening a vault file made elsewhere', () => {
  /** A vault as it would be copied off another computer. */
  const vaultFrom = async () => {
    const other = registry();
    await create(other);
    return readFileSync(join(other.dir, 'eric-ouellette.kinfolio.json'), 'utf8');
  };

  test('adds it as a profile that opens with its own passphrases', async () => {
    const vault = await vaultFrom();
    const r = registry();
    assert.deepEqual(await r.importVault({ name: 'Eric (from the PC)', passphrase: eric.familyPassphrase, vault }), {
      id: 'eric-from-the-pc', name: 'Eric (from the PC)',
    });
    const store = (await r.store('eric-from-the-pc'))!;
    assert.equal((await store.signIn(eric.ownerPassphrase)).role, 'owner');
    assert.equal(store.read().settings.ownerName, 'Eric Ouellette');
  });

  test('keeps the vault exactly as it was: same encryption, nothing re-written', async () => {
    const vault = await vaultFrom();
    const r = registry();
    await r.importVault({ name: 'Eric', passphrase: eric.ownerPassphrase, vault });
    assert.deepEqual(JSON.parse(readFileSync(join(r.dir, 'eric.kinfolio.json'), 'utf8')), JSON.parse(vault));
  });

  test('extra fields in the file are dropped', async () => {
    const file = { ...JSON.parse(await vaultFrom()), note: 'not part of the format' };
    const r = registry();
    await r.importVault({ name: 'Eric', passphrase: eric.ownerPassphrase, vault: JSON.stringify(file) });
    assert.equal('note' in JSON.parse(readFileSync(join(r.dir, 'eric.kinfolio.json'), 'utf8')), false);
  });

  const damaged: [string, (v: Record<string, any>) => unknown, RegExp][] = [
    ['not JSON at all', () => 'hello', /not an HeirFolder vault/],
    ['some other JSON file', () => ({ profiles: [] }), /not an HeirFolder vault/],
    ['a newer format version', (v) => ({ ...v, version: 3 }), /newer version/],
    ['two slots with the same id', (v) => ({ ...v, keySlots: [v.keySlots[0], { ...v.keySlots[1], id: 'owner' }] }), /damaged/],
    ['a family slot called owner', (v) => ({ ...v, keySlots: [{ ...v.keySlots[0], id: 'me' }, v.keySlots[1]] }), /damaged/],
    ['no family slot', (v) => ({ ...v, keySlots: [v.keySlots[0]] }), /damaged/],
    ['too many family slots', (v) => ({ ...v, keySlots: [v.keySlots[0], ...Array.from({ length: 9 }, (_, i) => ({ ...v.keySlots[1], id: `f${i}` }))] }), /damaged/],
    ['a damaged keyring', (v) => ({ ...v, keyring: { iv: 'x' } }), /damaged/],
    ['an unknown key derivation', (v) => ({ ...v, kdf: { ...v.kdf, name: 'pbkdf2' } }), /damaged/],
    ['key derivation costly enough to freeze the app', (v) => ({ ...v, kdf: { ...v.kdf, N: 2 ** 24 } }), /damaged/],
    ['a cost that is not a power of two', (v) => ({ ...v, kdf: { ...v.kdf, N: 1000 } }), /damaged/],
    ['one key slot missing', (v) => ({ ...v, keySlots: v.keySlots.slice(0, 1) }), /damaged/],
    ['two owner slots', (v) => ({ ...v, keySlots: [v.keySlots[0], v.keySlots[0]] }), /damaged/],
    ['a short authentication tag', (v) => ({ ...v, payload: { ...v.payload, tag: 'AAAA' } }), /damaged/],
    ['no payload', (v) => ({ ...v, payload: undefined }), /damaged/],
  ];
  for (const [label, change, message] of damaged) {
    test(`refuses ${label}`, async () => {
      const base = JSON.parse(await vaultFrom());
      const changed = change(base);
      const r = registry();
      await rejectsFields(
        r.importVault({ name: 'Eric', passphrase: eric.ownerPassphrase, vault: typeof changed === 'string' ? changed : JSON.stringify(changed) }),
        { vault: message },
      );
      assert.deepEqual(await r.list(), []);
    });
  }

  test('refuses a passphrase that does not open it', async () => {
    const r = registry();
    await rejectsFields(r.importVault({ name: 'Eric', passphrase: 'not-the-passphrase', vault: await vaultFrom() }), {
      passphrase: /does not open this vault/,
    });
  });

  test('needs a name not already used, a file and a passphrase', async () => {
    const r = registry();
    await create(r);
    await rejectsFields(r.importVault({ name: 'eric ouellette', passphrase: '', vault: '' }), {
      name: /already a profile/, passphrase: /Enter a passphrase/, vault: /Choose a vault file/,
    });
  });

  test('never overwrites a vault file already on disk', async () => {
    const vault = await vaultFrom();
    const dir = tempDir();
    writeFileSync(join(dir, 'eric.kinfolio.json'), 'left here by hand');
    const r = registry(dir);
    assert.equal((await r.importVault({ name: 'Eric', passphrase: eric.ownerPassphrase, vault })).id, 'eric-2');
    assert.equal(readFileSync(join(dir, 'eric.kinfolio.json'), 'utf8'), 'left here by hand');
  });

  test('counts towards the profile limit', async () => {
    const vault = await vaultFrom();
    const r = registry(tempDir(), 1);
    await create(r);
    await assert.rejects(r.importVault({ name: 'Second', passphrase: eric.ownerPassphrase, vault }), TooManyProfilesError);
  });
});
