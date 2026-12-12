import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDemoVault } from '../../src/server/demo-data';
import { buildEmptyVault } from '../../src/server/empty-vault';
import { gettingStarted } from '../../src/shared/getting-started';
import type { Asset, VaultData } from '../../src/shared/types';

const demo = () => buildDemoVault();
const empty = () => buildEmptyVault('Sam Rivera');

/** One active asset from the demo data, with changes. */
function withAssets(vault: VaultData, ...changes: Partial<Asset>[]): VaultData {
  const template = demo().assets[0];
  return { ...vault, assets: changes.map((c, i) => ({ ...template, id: `a${i}`, ...c })) };
}

const done = (vault: VaultData) =>
  Object.fromEntries(gettingStarted(vault).steps.map((s) => [s.id, s.done]));

describe('gettingStarted', () => {
  test('a new vault has every step to do, in this order', () => {
    const list = gettingStarted(empty());
    assert.deepEqual(list.steps.map((s) => s.id), ['asset', 'how-to-claim', 'contact', 'document', 'guide-step']);
    assert.equal(list.doneCount, 0);
    assert.equal(list.complete, false);
  });

  test('each step links to where you do it', () => {
    assert.deepEqual(
      Object.fromEntries(gettingStarted(empty()).steps.map((s) => [s.id, s.href])),
      {
        asset: '#/assets/new',
        'how-to-claim': '#/assets',
        contact: '#/contacts/new',
        document: '#/documents/new',
        'guide-step': '#/guide/new',
      },
    );
  });

  test('the demo vault is complete', () => {
    const list = gettingStarted(demo());
    assert.equal(list.complete, true);
    assert.equal(list.doneCount, list.steps.length);
  });

  test('each kind of record ticks off its own step', () => {
    const vault = empty();
    vault.contacts = demo().contacts.slice(0, 1);
    assert.deepEqual(done(vault), { asset: false, 'how-to-claim': false, contact: true, document: false, 'guide-step': false });
    vault.documents = demo().documents.slice(0, 1);
    vault.guideSteps = demo().guideSteps.slice(0, 1);
    assert.equal(gettingStarted(vault).doneCount, 3);
  });

  describe('"how to claim"', () => {
    const cases: { name: string; assets: Partial<Asset>[]; done: boolean }[] = [
      { name: 'an item with instructions', assets: [{ howToClaim: 'Call the bank.' }], done: true },
      { name: 'only blank instructions', assets: [{ howToClaim: '' }], done: false },
      { name: 'instructions that are only spaces', assets: [{ howToClaim: '   \n ' }], done: false },
      { name: 'instructions only on a closed item', assets: [{ howToClaim: 'Call.', status: 'closed' }], done: false },
      { name: 'one of several items', assets: [{ howToClaim: '' }, { howToClaim: 'Call.' }], done: true },
    ];
    for (const c of cases) {
      test(`${c.name}: ${c.done ? 'done' : 'not done'}`, () => {
        assert.equal(done(withAssets(empty(), ...c.assets))['how-to-claim'], c.done);
      });
    }

    test('an asset without instructions still counts as "first asset added"', () => {
      assert.equal(done(withAssets(empty(), { howToClaim: '' })).asset, true);
    });

    test('links straight to the first active item that still needs instructions', () => {
      const vault = withAssets(empty(), { howToClaim: '', status: 'closed' }, { howToClaim: '' }, { howToClaim: '' });
      const step = gettingStarted(vault).steps.find((s) => s.id === 'how-to-claim')!;
      assert.equal(step.href, '#/assets/a1/edit');
    });
  });
});
