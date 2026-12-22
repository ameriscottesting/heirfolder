import { test, expect } from './api-fixtures';
import { buildAsset, buildContact, buildDocument, SEED } from '../data/factories';

test.describe('Contacts, documents and guide steps', () => {
  test('a contact needs a phone number or an email', async ({ owner }) => {
    const res = await owner.post('/api/contacts', { data: buildContact({ phone: '', email: '' }) });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields).toEqual({ phone: 'Add a phone number or email' });
  });

  for (const email of ['not-an-email', 'a@b', 'two@@example.com', 'space in@example.com']) {
    test(`rejects the email "${email}"`, async ({ owner }) => {
      const res = await owner.post('/api/contacts', { data: buildContact({ email }) });
      expect(res.status()).toBe(422);
      expect((await res.json()).fields.email).toBe('Enter a valid email address');
    });
  }

  test('a contact linked to an asset cannot be deleted until it is unlinked', async ({ owner, seed }) => {
    const contact = await seed.createContact(buildContact());
    const asset = await seed.createAsset(buildAsset({ contactIds: [contact.id] }));

    const blocked = await owner.delete(`/api/contacts/${contact.id}`);
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error).toMatch(/linked to 1 item/);

    await owner.put(`/api/assets/${asset.id}`, { data: { ...asset, contactIds: [] } });
    expect((await owner.delete(`/api/contacts/${contact.id}`)).status()).toBe(204);
  });

  test('a seeded contact used by the guide cannot be deleted', async ({ owner }) => {
    expect((await owner.delete(`/api/contacts/${SEED.ukLawyer}`)).status()).toBe(409);
  });

  test('a document needs a title and a location', async ({ owner }) => {
    const res = await owner.post('/api/documents', { data: buildDocument({ title: '', location: ' ' }) });
    expect(res.status()).toBe(422);
    expect(Object.keys((await res.json()).fields).sort()).toEqual(['location', 'title']);
  });

  test('a document linked to an asset cannot be deleted', async ({ owner }) => {
    expect((await owner.delete(`/api/documents/${SEED.ukWill}`)).status()).toBe(409);
  });

  test('guide steps validate order and contact', async ({ owner }) => {
    const bad = await owner.post('/api/guide-steps', { data: { order: 0, title: 'x', detail: '', contactId: 'ghost' } });
    expect(bad.status()).toBe(422);
    expect(Object.keys((await bad.json()).fields).sort()).toEqual(['contactId', 'order']);

    const ok = await owner.post('/api/guide-steps', { data: { order: 99, title: 'Temporary step', detail: '', contactId: SEED.coNotary } });
    expect(ok.status()).toBe(201);
    expect((await owner.delete(`/api/guide-steps/${(await ok.json()).id}`)).status()).toBe(204);
  });

  test('rates are validated without being changed', async ({ owner }) => {
    const before = (await (await owner.get('/api/vault')).json()).rates;
    const res = await owner.put('/api/rates', {
      data: { asOf: '2099-01-01', usdTo: { USD: '2', GBP: '-0.79', COP: '4000.1234567' } },
    });
    expect(res.status()).toBe(422);
    expect(Object.keys((await res.json()).fields).sort()).toEqual(['COP', 'GBP', 'USD', 'asOf']);
    expect((await (await owner.get('/api/vault')).json()).rates).toEqual(before);
  });

  test('rates for an unknown currency, or without USD at 1, are refused without being changed', async ({ owner }) => {
    const before = (await (await owner.get('/api/vault')).json()).rates;
    const unknown = await owner.put('/api/rates', { data: { asOf: '2026-11-30', usdTo: { USD: '1', XYZ: '2', eur: '0.9' } } });
    expect(unknown.status()).toBe(422);
    expect(Object.keys((await unknown.json()).fields).sort()).toEqual(['XYZ', 'eur']);
    const noUsd = await owner.put('/api/rates', { data: { asOf: '2026-11-30', usdTo: { EUR: '0.9' } } });
    expect(Object.keys((await noUsd.json()).fields)).toEqual(['USD']);
    const notAnObject = await owner.put('/api/rates', { data: { asOf: '2026-11-30', usdTo: ['USD'] } });
    expect(Object.keys((await notAnObject.json()).fields)).toEqual(['usdTo']);
    expect((await (await owner.get('/api/vault')).json()).rates).toEqual(before);
  });

  test('the number style must be one HeirFolder knows', async ({ owner }) => {
    const before = (await (await owner.get('/api/vault')).json()).settings;
    const res = await owner.put('/api/settings', { data: { numberStyle: 'apostrophe' } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields).toEqual({ numberStyle: 'Choose a number style' });
    expect((await (await owner.get('/api/vault')).json()).settings).toEqual(before);
  });

  test('totals cannot switch to a currency that has no rate', async ({ owner }) => {
    const before = (await (await owner.get('/api/vault')).json()).settings;
    const res = await owner.put('/api/settings', { data: { reportingCurrency: 'CHF' } });
    expect(res.status()).toBe(422);
    expect((await res.json()).fields.reportingCurrency).toBe('Add an exchange rate for CHF first, so totals can be shown in it');
    expect((await (await owner.get('/api/vault')).json()).settings).toEqual(before);
  });
});
