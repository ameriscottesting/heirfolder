import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDemoVault } from '../../src/core/demo-data';
import { applyChoices, mergeVaults, same, tidyLinks, type MergeSide } from '../../src/shared/merge';
import type { Asset, VaultData } from '../../src/shared/types';

/**
 * Merging two copies of a vault record by record (src/shared/merge.ts). Every case starts from the
 * demo vault as the copy both devices last shared, changes each side, and checks the result.
 */

const base = (): VaultData => buildDemoVault();
const asset = (data: VaultData, i = 0): Asset => data.assets[i];
const names = (data: VaultData) => data.assets.map((a) => a.name);

function both(change: { device?: (d: VaultData) => void; drive?: (d: VaultData) => void }) {
  const b = base();
  const device = structuredClone(b);
  const drive = structuredClone(b);
  change.device?.(device);
  change.drive?.(drive);
  return { b, device, drive };
}

describe('three-way merge: one record at a time', () => {
  const newAsset = (data: VaultData, id: string, name: string) => data.assets.push({ ...structuredClone(asset(data)), id, name });

  const cases: { name: string; device?: (d: VaultData) => void; drive?: (d: VaultData) => void; check: (m: VaultData, b: VaultData) => void; from: [number, number] }[] = [
    { name: 'nothing changed', check: (m, b) => assert.ok(same(m, b)), from: [0, 0] },
    { name: 'edited on this device only', device: (d) => void (asset(d).name = 'Edited here'), check: (m) => assert.equal(asset(m).name, 'Edited here'), from: [1, 0] },
    { name: 'edited in Drive only', drive: (d) => void (asset(d).name = 'Edited there'), check: (m) => assert.equal(asset(m).name, 'Edited there'), from: [0, 1] },
    {
      name: 'different records edited on each side: both edits kept',
      device: (d) => void (asset(d, 0).name = 'First, here'),
      drive: (d) => void (asset(d, 1).name = 'Second, there'),
      check: (m) => {
        assert.equal(asset(m, 0).name, 'First, here');
        assert.equal(asset(m, 1).name, 'Second, there');
      },
      from: [1, 1],
    },
    { name: 'the same edit on both sides', device: (d) => void (asset(d).notes = 'Same'), drive: (d) => void (asset(d).notes = 'Same'), check: (m) => assert.equal(asset(m).notes, 'Same'), from: [0, 0] },
    { name: 'added on this device', device: (d) => newAsset(d, 'new-here', 'New here'), check: (m) => assert.ok(names(m).includes('New here')), from: [1, 0] },
    { name: 'added in Drive', drive: (d) => newAsset(d, 'new-there', 'New there'), check: (m) => assert.ok(names(m).includes('New there')), from: [0, 1] },
    {
      name: 'added on both sides: both kept, this device\'s order first',
      device: (d) => newAsset(d, 'new-here', 'New here'),
      drive: (d) => newAsset(d, 'new-there', 'New there'),
      check: (m) => assert.deepEqual(names(m).slice(-2), ['New here', 'New there']),
      from: [1, 1],
    },
    { name: 'deleted on this device', device: (d) => void d.contacts.pop(), check: (m, b) => assert.equal(m.contacts.length, b.contacts.length - 1), from: [1, 0] },
    { name: 'deleted in Drive', drive: (d) => void d.documents.pop(), check: (m, b) => assert.equal(m.documents.length, b.documents.length - 1), from: [0, 1] },
    { name: 'deleted on both', device: (d) => void d.guideSteps.pop(), drive: (d) => void d.guideSteps.pop(), check: (m, b) => assert.equal(m.guideSteps.length, b.guideSteps.length - 1), from: [0, 0] },
    { name: 'settings changed in Drive only', drive: (d) => void (d.settings.reviewIntervalDays = 90), check: (m) => assert.equal(m.settings.reviewIntervalDays, 90), from: [0, 1] },
    { name: 'rates changed on this device only', device: (d) => void (d.rates.asOf = '2026-12-01'), check: (m) => assert.equal(m.rates.asOf, '2026-12-01'), from: [1, 0] },
  ];

  for (const c of cases) {
    test(c.name, () => {
      const { b, device, drive } = both(c);
      const plan = mergeVaults(b, device, drive);
      assert.deepEqual(plan.conflicts, []);
      assert.equal(plan.threeWay, true);
      c.check(plan.merged, b);
      assert.deepEqual([plan.fromDevice, plan.fromDrive], c.from);
    });
  }
});

describe('conflicts: the same record changed differently on each side', () => {
  test('lists the record, its name and only the fields that differ', () => {
    const { b, device, drive } = both({
      device: (d) => void (asset(d).valueMinor = 111),
      drive: (d) => {
        asset(d).valueMinor = 222;
        asset(d).notes = 'From the phone';
      },
    });
    const plan = mergeVaults(b, device, drive);
    assert.equal(plan.conflicts.length, 1);
    const [c] = plan.conflicts;
    assert.equal(c.key, `assets:${asset(b).id}`);
    assert.equal(c.kind, 'asset');
    assert.equal(c.label, asset(b).name);
    assert.equal(c.deletedOn, null);
    assert.deepEqual(c.differences.map((d) => d.field).sort(), ['notes', 'valueMinor']);
    assert.deepEqual(c.differences.find((d) => d.field === 'valueMinor'), { field: 'valueMinor', device: '111', drive: '222' });
    // Until the owner chooses, the plan holds this device's version.
    assert.equal(asset(plan.merged).valueMinor, 111);
  });

  test('edited on one side, deleted on the other, is a conflict that says where it was deleted', () => {
    const { b, device, drive } = both({ device: (d) => void (d.contacts[0].phone = '+1 555 0100'), drive: (d) => void d.contacts.shift() });
    const [c] = mergeVaults(b, device, drive).conflicts;
    assert.equal(c.kind, 'contact');
    assert.equal(c.deletedOn, 'drive');
  });

  test('preferences changed differently is one conflict', () => {
    const { b, device, drive } = both({ device: (d) => void (d.settings.ownerName = 'Here'), drive: (d) => void (d.settings.ownerName = 'There') });
    const [c] = mergeVaults(b, device, drive).conflicts;
    assert.deepEqual([c.key, c.kind, c.label], ['settings', 'settings', 'Preferences']);
  });

  const picks: [MergeSide, string][] = [['device', 'Here'], ['drive', 'There']];
  for (const [side, expected] of picks) {
    test(`choosing ${side} keeps that version and every other merged change`, () => {
      const { b, device, drive } = both({
        device: (d) => {
          asset(d).name = 'Here';
          asset(d, 1).notes = 'Only here';
        },
        drive: (d) => {
          asset(d).name = 'There';
          d.settings.reviewIntervalDays = 30;
        },
      });
      const plan = mergeVaults(b, device, drive);
      const { data } = applyChoices(plan, device, drive, { [plan.conflicts[0].key]: side });
      assert.equal(asset(data).name, expected);
      assert.equal(asset(data, 1).notes, 'Only here');
      assert.equal(data.settings.reviewIntervalDays, 30);
    });
  }

  test('choosing the side that deleted a record removes it', () => {
    const { b, device, drive } = both({ device: (d) => void (d.documents[0].notes = 'Edited'), drive: (d) => void d.documents.shift() });
    const plan = mergeVaults(b, device, drive);
    const { data } = applyChoices(plan, device, drive, { [plan.conflicts[0].key]: 'drive' });
    assert.equal(data.documents.length, b.documents.length - 1);
  });

  test('choosing a record this device deleted brings it back', () => {
    const { b, device, drive } = both({ device: (d) => void d.contacts.shift(), drive: (d) => void (d.contacts[0].phone = '+44 20 0000') });
    const plan = mergeVaults(b, device, drive);
    const { data } = applyChoices(plan, device, drive, { [plan.conflicts[0].key]: 'drive' });
    assert.ok(data.contacts.some((c) => c.phone === '+44 20 0000'));
  });

  test('every conflict needs a choice', () => {
    const { b, device, drive } = both({ device: (d) => void (asset(d).name = 'A'), drive: (d) => void (asset(d).name = 'B') });
    const plan = mergeVaults(b, device, drive);
    assert.throws(() => applyChoices(plan, device, drive, {}), /Choose a version for: /);
    assert.throws(() => applyChoices(plan, device, drive, { [plan.conflicts[0].key]: 'both' as MergeSide }), /Choose a version/);
  });
});

describe('without the shared version (Drive dropped it)', () => {
  test('a record on one side only is kept, whichever side', () => {
    const { device, drive } = both({ device: (d) => void d.contacts.shift(), drive: (d) => void d.documents.shift() });
    const plan = mergeVaults(null, device, drive);
    assert.equal(plan.threeWay, false);
    assert.equal(plan.merged.contacts.length, buildDemoVault().contacts.length);
    assert.equal(plan.merged.documents.length, buildDemoVault().documents.length);
  });

  test('any record that differs is a conflict, even if only one side changed it', () => {
    const { device, drive } = both({ drive: (d) => void (asset(d).notes = 'Changed there') });
    const plan = mergeVaults(null, device, drive);
    assert.equal(plan.conflicts.length, 1);
  });
});

describe('links to records that are gone', () => {
  test('an asset linked to a contact the other side deleted loses only that link', () => {
    const { b, device, drive } = both({});
    const linked = device.assets.find((a) => a.contactIds.length > 0)!;
    const gone = linked.contactIds[0];
    drive.contacts = drive.contacts.filter((c) => c.id !== gone);
    // The app only deletes a contact nothing links to, so the other side unlinked it first.
    for (const a of drive.assets) a.contactIds = a.contactIds.filter((id) => id !== gone);
    for (const s of drive.guideSteps) if (s.contactId === gone) s.contactId = null;
    // Meanwhile this device linked another asset to it.
    const other = device.assets.find((a) => !a.contactIds.includes(gone))!;
    other.contactIds = [...other.contactIds, gone];
    const plan = mergeVaults(b, device, drive);
    const { data, linksRemoved } = applyChoices(plan, device, drive, {});
    assert.ok(!data.contacts.some((c) => c.id === gone));
    assert.ok(!data.assets.some((a) => a.contactIds.includes(gone)));
    assert.equal(linksRemoved, 1);
  });

  test('tidyLinks clears secured-against, documents and guide-step contacts that are gone', () => {
    const data = buildDemoVault();
    data.assets[0].securedAgainstId = 'missing-asset';
    data.assets[0].documentIds = ['missing-doc'];
    data.guideSteps[0].contactId = 'missing-contact';
    assert.equal(tidyLinks(data), 3);
    assert.equal(data.assets[0].securedAgainstId, null);
    assert.deepEqual(data.assets[0].documentIds, []);
    assert.equal(data.guideSteps[0].contactId, null);
  });
});

describe('deep equality', () => {
  test('ignores key order, notices everything else', () => {
    assert.ok(same({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }));
    assert.ok(!same({ a: 1 }, { a: 1, b: undefined }));
    assert.ok(!same([1, 2], [2, 1]));
    assert.ok(!same(null, {}));
    assert.ok(!same([], {}));
  });
});
