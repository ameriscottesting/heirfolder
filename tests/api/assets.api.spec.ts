import { test, expect } from './api-fixtures';
import { buildAsset, SEED, uid } from '../data/factories';
import type { Asset, AssetInput } from '../../src/shared/types';
import { TEST_TODAY } from '../support/constants';

test.describe('Assets API', () => {
  test('create, read, update and delete an asset @smoke', async ({ owner }) => {
    const input = buildAsset({ name: `Lifecycle ${uid()}`, currency: 'GBP', country: 'UK', valueMinor: 123_456 });

    const created = await owner.post('/api/assets', { data: input });
    expect(created.status()).toBe(201);
    const asset = (await created.json()) as Asset;
    expect(asset).toEqual({ id: expect.any(String), ...input });

    const fetched = await owner.get(`/api/assets/${asset.id}`);
    expect(await fetched.json()).toEqual(asset);

    const updated = await owner.put(`/api/assets/${asset.id}`, { data: { ...input, valueMinor: 200_000, status: 'closed' } });
    expect(updated.status()).toBe(200);
    expect(await updated.json()).toMatchObject({ id: asset.id, valueMinor: 200_000, status: 'closed' });

    expect((await owner.delete(`/api/assets/${asset.id}`)).status()).toBe(204);
    expect((await owner.get(`/api/assets/${asset.id}`)).status()).toBe(404);
  });

  test('unknown fields are ignored and the id cannot be chosen by the client (mass assignment)', async ({ owner, seed }) => {
    // Sent as raw JSON so "__proto__" arrives as a real key, as an attacker would send it.
    const body = JSON.stringify({ ...buildAsset(), id: 'my-own-id', isAdmin: true }).replace(/^\{/, '{"__proto__":{"polluted":true},');
    const res = await owner.post('/api/assets', { data: body, headers: { 'Content-Type': 'application/json' } });
    expect(res.status()).toBe(201);
    const asset = await res.json();
    seed.track('/api/assets', asset.id);
    expect(asset.id).not.toBe('my-own-id');
    expect(asset).not.toHaveProperty('isAdmin');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  /** Each case breaks exactly one rule, so a failure points straight at the broken rule. */
  const invalidCases: { name: string; change: Partial<AssetInput>; field: string; message: RegExp }[] = [
    { name: 'blank name', change: { name: '   ' }, field: 'name', message: /required/ },
    { name: 'name too long', change: { name: 'x'.repeat(121) }, field: 'name', message: /120 characters/ },
    { name: 'unknown category', change: { category: 'boat' as never }, field: 'category', message: /category/ },
    { name: 'unknown country', change: { country: 'XX' }, field: 'country', message: /country/ },
    { name: 'Great Britain as GB (the UK is "UK")', change: { country: 'GB' }, field: 'country', message: /country/ },
    { name: 'unknown currency', change: { currency: 'XYZ' }, field: 'currency', message: /currency/ },
    { name: 'lower-case currency', change: { currency: 'eur' }, field: 'currency', message: /currency/ },
    { name: 'negative value', change: { valueMinor: -1 }, field: 'valueMinor', message: /zero or more/ },
    { name: 'fractional minor units', change: { valueMinor: 10.5 }, field: 'valueMinor', message: /zero or more/ },
    { name: 'value as a string', change: { valueMinor: '1000' as never }, field: 'valueMinor', message: /zero or more/ },
    { name: 'sole owner below 100%', change: { ownershipPercent: 50 }, field: 'ownershipPercent', message: /Sole ownership must be 100%/ },
    { name: 'share of 0%', change: { ownership: 'joint', coOwners: 'Spouse', ownershipPercent: 0 }, field: 'ownershipPercent', message: /between/ },
    { name: 'share over 100%', change: { ownership: 'joint', coOwners: 'Spouse', ownershipPercent: 100.01 }, field: 'ownershipPercent', message: /between/ },
    { name: 'share with 3 decimals', change: { ownership: 'joint', coOwners: 'Spouse', ownershipPercent: 33.333 }, field: 'ownershipPercent', message: /between/ },
    { name: 'joint with no co-owner', change: { ownership: 'joint', ownershipPercent: 50, coOwners: '' }, field: 'coOwners', message: /who else/ },
    { name: 'future valuation date', change: { valuedOn: '2026-12-02' }, field: 'valuedOn', message: /future/ },
    { name: 'impossible date', change: { lastReviewedOn: '2026-02-30' }, field: 'lastReviewedOn', message: /valid date/ },
    { name: 'full account number', change: { reference: '1234 5678 9012' }, field: 'reference', message: /last 4 digits/ },
    { name: 'unknown contact', change: { contactIds: ['no-such-contact'] }, field: 'contactIds', message: /do not exist/ },
    { name: 'unknown document', change: { documentIds: ['no-such-doc'] }, field: 'documentIds', message: /do not exist/ },
    { name: 'secured against a missing asset', change: { category: 'loan', securedAgainstId: 'nope' }, field: 'securedAgainstId', message: /does not exist/ },
    { name: 'bad status', change: { status: 'sold' as never }, field: 'status', message: /status/ },
  ];

  for (const { name, change, field, message } of invalidCases) {
    test(`rejects ${name}`, async ({ owner }) => {
      const res = await owner.post('/api/assets', { data: buildAsset(change) });
      expect(res.status()).toBe(422);
      const body = await res.json();
      expect(body.error).toBe('Some fields need attention');
      expect(Object.keys(body.fields)).toEqual([field]);
      expect(body.fields[field]).toMatch(message);
    });
  }

  test('accepts the boundary values', async ({ seed }) => {
    await seed.createAsset(buildAsset({ valueMinor: 0 }));
    await seed.createAsset(buildAsset({ name: 'x'.repeat(120) }));
    await seed.createAsset(buildAsset({ ownership: 'joint', coOwners: 'Spouse', ownershipPercent: 0.01 }));
    await seed.createAsset(buildAsset({ valuedOn: TEST_TODAY, lastReviewedOn: '2024-02-29' }));
    await seed.createAsset(buildAsset({ currency: 'COP', valueMinor: Number.MAX_SAFE_INTEGER }));
  });

  test('an item cannot be secured against itself', async ({ owner, seed }) => {
    const loan = await seed.createAsset(buildAsset({ category: 'loan' }));
    const res = await owner.put(`/api/assets/${loan.id}`, { data: { ...loan, securedAgainstId: loan.id } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.securedAgainstId).toMatch(/itself/);
  });

  test('a property with a mortgage on it cannot be deleted', async ({ owner }) => {
    const res = await owner.delete(`/api/assets/${SEED.ukFlat}`);
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toContain('Manchester flat mortgage');
    expect((await owner.get(`/api/assets/${SEED.ukFlat}`)).status()).toBe(200);
  });

  test('a property can be deleted once its mortgage is gone', async ({ owner, seed }) => {
    const house = await seed.createAsset(buildAsset({ category: 'property', name: `House ${uid()}` }));
    const mortgage = await seed.createAsset(buildAsset({ category: 'mortgage', securedAgainstId: house.id }));
    expect((await owner.delete(`/api/assets/${house.id}`)).status()).toBe(409);
    expect((await owner.delete(`/api/assets/${mortgage.id}`)).status()).toBe(204);
    expect((await owner.delete(`/api/assets/${house.id}`)).status()).toBe(204);
  });

  test('updating or deleting a missing asset returns 404', async ({ owner }) => {
    expect((await owner.put('/api/assets/does-not-exist', { data: buildAsset() })).status()).toBe(404);
    expect((await owner.delete('/api/assets/does-not-exist')).status()).toBe(404);
  });

  test('rejects bodies that are not JSON objects', async ({ owner }) => {
    const notJson = await owner.post('/api/assets', { data: 'name=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(notJson.status()).toBe(415);
    const malformed = await owner.post('/api/assets', { data: '{"name":', headers: { 'Content-Type': 'application/json' } });
    expect(malformed.status()).toBe(400);
    const array = await owner.post('/api/assets', { data: [buildAsset()] });
    expect(array.status()).toBe(400);
  });

  test('rejects oversized request bodies', async ({ owner }) => {
    const res = await owner.post('/api/assets', { data: buildAsset({ notes: 'x'.repeat(1_100_000) }) });
    expect(res.status()).toBe(413);
  });

  test('unsupported methods are refused', async ({ owner }) => {
    expect((await owner.patch(`/api/assets/${SEED.ukFlat}`, { data: {} })).status()).toBe(405);
  });
});
