import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkContent, checkPath, findVaultFiles } from '../../scripts/lib/vault-guard';
import { createVaultFile } from '../../src/server/crypto';

/** The CI check that keeps real vaults and profile lists out of Git (npm run check:vaults). */
describe('vault guard', () => {
  const blockedPaths = [
    'data/profiles.json',
    'data/eric-ouellette.kinfolio.json',
    'data/notes.txt',
    'backup/vault.kinfolio.json',
    'some/dir/profiles.json',
    'Demo.KINFOLIO.JSON',
    'data\\windows-path.kinfolio.json',
    '.tmp/test-data/demo.kinfolio.json',
    '.auth/owner.json',
    'vault.kinfolio.json.tmp',
    'google-client.json',
    'somewhere/google-token.json',
    'client_secret_1234-abc.apps.googleusercontent.com.json',
    'sync.json',
  ];
  for (const path of blockedPaths) test(`blocks ${path}`, () => assert.notEqual(checkPath(path), null));

  const allowedPaths = ['tests/data/factories.ts', 'src/server/profiles.ts', 'docs/DATA-MODEL.md', 'package.json', 'metadata/x.json'];
  for (const path of allowedPaths) test(`allows ${path}`, () => assert.equal(checkPath(path), null));

  test('spots a Google client secret or refresh token saved under any name', () => {
    // Built with JSON.stringify so this test file itself doesn't look like a secret to the guard.
    assert.notEqual(checkContent(JSON.stringify({ installed: { client_id: 'x', client_secret: 'GOCSPX-abcdefgh' } })), null);
    assert.notEqual(checkContent(JSON.stringify({ refresh_token: '1//0abcdefghijk' }, null, 1)), null);
    // Code that only names the fields is fine.
    assert.equal(checkContent("const body = { refresh_token: token, client_secret: secret };"), null);
    assert.equal(checkContent('{"refresh_token": ""}'), null);
  });

  test('spots a vault saved under any name', async () => {
    const { file } = await createVaultFile('{}', { owner: 'owner-passphrase-1', nextOfKin: 'family-passphrase-1' }, { name: 'scrypt', N: 1024, r: 8, p: 1 });
    assert.match(checkContent(JSON.stringify(file, null, 2)) ?? '', /vault/);
    assert.match(checkContent(JSON.stringify(file)) ?? '', /vault/);
  });

  test('spots a profile list saved under any name', () => {
    const list = { version: 1, profiles: [{ id: 'eric', name: 'Eric', file: 'eric.kinfolio.json' }] };
    assert.match(checkContent(JSON.stringify(list, null, 2)) ?? '', /profile list/);
  });

  test('source code that mentions the vault format is fine', () => {
    assert.equal(checkContent("const file = { format: 'kinfolio-vault', keySlots: [] };"), null);
  });

  test('reports every problem file with a reason', () => {
    const files: Record<string, string> = {
      'src/app.ts': 'export {}',
      // Built at runtime: a literal vault header in this file would trip the very check it tests.
      'notes/backup.json': JSON.stringify({ format: 'kinfolio-vault' }),
      'data/profiles.json': '',
    };
    assert.deepEqual(findVaultFiles(Object.keys(files), (p) => files[p]), [
      { path: 'notes/backup.json', reason: 'contains an encrypted vault' },
      { path: 'data/profiles.json', reason: 'profile list file name' },
    ]);
  });
});
