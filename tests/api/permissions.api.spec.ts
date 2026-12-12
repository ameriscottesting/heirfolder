import { test, expect } from './api-fixtures';
import { buildAsset, buildContact, buildDocument, SEED } from '../data/factories';

/**
 * The next-of-kin passphrase is read-only. Every write must be refused,
 * and the refusal must not change anything.
 */
test.describe('Family (read-only) access', () => {
  test('can read everything the guide needs', async ({ family }) => {
    for (const path of ['/api/vault', '/api/summary', '/api/assets', '/api/contacts', '/api/documents', '/api/guide-steps']) {
      expect((await family.get(path)).status(), path).toBe(200);
    }
  });

  const writes: [string, string, () => unknown][] = [
    ['POST', '/api/assets', () => buildAsset()],
    ['PUT', `/api/assets/${SEED.ukFlat}`, () => buildAsset()],
    ['DELETE', `/api/assets/${SEED.ukPension}`, () => undefined],
    ['POST', '/api/contacts', () => buildContact()],
    ['DELETE', `/api/contacts/${SEED.ukLawyer}`, () => undefined],
    ['POST', '/api/documents', () => buildDocument()],
    ['POST', '/api/guide-steps', () => ({ order: 9, title: 'x', detail: '', contactId: null })],
    ['PUT', '/api/rates', () => ({ asOf: '2026-11-30', usdTo: { USD: '1', GBP: '0.5', COP: '1' } })],
    ['PUT', '/api/settings', () => ({ ownerName: 'Someone else' })],
    ['POST', '/api/rates/refresh', () => ({})],
    // Asking to skip rows with problems doesn't change who may import.
    ['POST', '/api/import/assets', () => ({ csv: 'Name,Type,Country,Value\nSneaky,Savings,US,1\nBad,Savings,FR,1\n', skipInvalid: true })],
    ['POST', '/api/import/contacts', () => ({ csv: 'Name,Role,Country,Phone\nSneaky,Lawyer,US,+1 555\n' })],
    ['POST', '/api/import/documents', () => ({ csv: 'Title,Type,Country,Location\nSneaky,Will,US,Drawer\n' })],
    ['POST', '/api/import/steps', () => ({ csv: 'Step,Details\nSneaky,Do it\n' })],
  ];

  for (const [method, path, body] of writes) {
    test(`${method} ${path} is forbidden`, async ({ family, owner }) => {
      const before = await (await owner.get('/api/vault')).json();
      const res = await family.fetch(path, { method, data: body() });
      expect(res.status()).toBe(403);
      expect(await res.json()).toEqual({ error: 'Only the owner can make changes' });
      // Nothing changed for the items this request targeted.
      const after = await (await owner.get('/api/vault')).json();
      expect(after.settings).toEqual(before.settings);
      expect(after.rates).toEqual(before.rates);
      expect(after.assets.find((a: { id: string }) => a.id === SEED.ukFlat))
        .toEqual(before.assets.find((a: { id: string }) => a.id === SEED.ukFlat));
    });
  }

  test('cannot preview an import or download the template', async ({ family }) => {
    expect((await family.post('/api/import/assets/preview', { data: { csv: 'Name\n' } })).status()).toBe(403);
    expect((await family.get('/api/import/assets/template')).status()).toBe(403);
  });

  test('cannot see the automatic exchange rate status', async ({ family }) => {
    const res = await family.get('/api/rates/status');
    expect(res.status()).toBe(403);
  });
});
