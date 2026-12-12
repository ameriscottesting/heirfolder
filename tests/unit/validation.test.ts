import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validateAsset, validateContact } from '../../src/shared/validation';
import { buildAsset } from '../data/factories';

const TODAY = '2026-12-01';

describe('validateAsset', () => {
  test('a complete asset is valid', () => assert.deepEqual(validateAsset(buildAsset(), TODAY), {}));

  test('reports every problem at once', () => {
    const errors = validateAsset({ ...buildAsset(), name: '', valueMinor: -1, valuedOn: 'yesterday' }, TODAY);
    assert.deepEqual(Object.keys(errors).sort(), ['name', 'valueMinor', 'valuedOn']);
  });

  for (const reference of ['ending 4821', 'policy 0042', 'title MAN-0000', '12345678']) {
    test(`allows the short reference "${reference}"`, () => {
      assert.equal(validateAsset(buildAsset({ reference }), TODAY).reference, undefined);
    });
  }
  for (const reference of ['123456789', '1234-5678-9012', 'GB29 NWBK 6016 1331 9268 19']) {
    test(`blocks the full number "${reference}"`, () => {
      assert.match(validateAsset(buildAsset({ reference }), TODAY).reference ?? '', /last 4 digits/);
    });
  }

  test('trust ownership needs co-owners', () => {
    assert.ok(validateAsset(buildAsset({ ownership: 'trust', ownershipPercent: 100, coOwners: '' }), TODAY).coOwners);
  });
});

describe('validateContact', () => {
  test('a phone number alone is enough', () => {
    assert.deepEqual(validateContact({ name: 'A', role: 'bank', country: 'CO', phone: '+57 1', email: '' }), {});
  });
});
