import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDemoVault } from '../../src/core/demo-data';
import { daysBetween, needsReview, summarise } from '../../src/shared/summary';
import type { VaultData } from '../../src/shared/types';

const TODAY = '2026-12-01';

describe('daysBetween', () => {
  test('counts calendar days', () => assert.equal(daysBetween('2026-11-01', '2026-12-01'), 30));
  test('handles leap years', () => assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2));
  test('is negative backwards', () => assert.equal(daysBetween('2026-12-01', '2026-11-30'), -1));
});

describe('summarise (demo data)', () => {
  const summary = summarise(buildDemoVault(), TODAY);

  // Expected figures worked out by hand from src/core/demo-data.ts at GBP 0.79, COP 4000:
  //   US: checking 12,500 × 50% = 6,250; 401(k) 185,000                       = 191,250.00
  //   UK: flat £240,000 → 303,797.47; pension £62,000 → 78,481.01             = 382,278.48
  //   CO: apartment COP 650m → 162,500; savings COP 24m → 6,000               = 168,500.00
  //   Debts: mortgage £90,000 → 113,924.05.  Life insurance 500,000 is a payout, not an asset.
  test('total assets', () => assert.equal(summary.assetsMinor, 742_028_48));
  test('total debts', () => assert.equal(summary.liabilitiesMinor, 113_924_05));
  test('net worth', () => assert.equal(summary.netWorthMinor, 628_104_43));
  test('life insurance is reported separately', () => assert.equal(summary.payoutsOnDeathMinor, 500_000_00));
  test('per-country totals, A to Z by country name', () => {
    assert.deepEqual(summary.byCountry, [
      { country: 'CO', assetsMinor: 168_500_00, liabilitiesMinor: 0 },
      { country: 'UK', assetsMinor: 382_278_48, liabilitiesMinor: 113_924_05 },
      { country: 'US', assetsMinor: 191_250_00, liabilitiesMinor: 0 },
    ]);
  });
  test('every rate is there, so nothing is left out', () => {
    assert.deepEqual(summary.missingRates, []);
    assert.deepEqual(summary.unconverted, []);
  });
  test('flags items not reviewed in 180 days', () => {
    assert.deepEqual(summary.needsReview.sort(), ['asset-uk-pension', 'asset-us-life']);
  });
  test('rates from 3 days ago are not stale', () => assert.equal(summary.ratesStale, false));
});

describe('summarise rules', () => {
  const fresh = (): VaultData => buildDemoVault();

  test('closed items are left out', () => {
    const data = fresh();
    const before = summarise(data, TODAY).assetsMinor;
    data.assets.find((a) => a.id === 'asset-us-401k')!.status = 'closed';
    assert.equal(summarise(data, TODAY).assetsMinor, before - 185_000_00);
  });

  test('a different reporting currency converts every total', () => {
    const data = fresh();
    data.settings.reportingCurrency = 'GBP';
    const s = summarise(data, TODAY);
    assert.equal(s.reportingCurrency, 'GBP');
    assert.equal(s.liabilitiesMinor, 90_000_00); // the mortgage is already in GBP
  });

  test('rates older than the limit are stale', () => {
    const data = fresh();
    data.rates.asOf = '2026-10-31'; // 31 days before TODAY, limit is 30
    assert.equal(summarise(data, TODAY).ratesStale, true);
    data.rates.asOf = '2026-11-01'; // exactly 30 days: still fine
    assert.equal(summarise(data, TODAY).ratesStale, false);
  });

  test('review boundary: exactly the interval is not overdue, one day more is', () => {
    const asset = { ...fresh().assets[0], lastReviewedOn: '2026-06-04' }; // 180 days before TODAY
    assert.equal(needsReview(asset, TODAY, 180), false);
    assert.equal(needsReview({ ...asset, lastReviewedOn: '2026-06-03' }, TODAY, 180), true);
    assert.equal(needsReview({ ...asset, lastReviewedOn: '2020-01-01', status: 'closed' }, TODAY, 180), false);
  });

  test('an empty vault is all zeros, with no countries', () => {
    const data = fresh();
    data.assets = [];
    const s = summarise(data, TODAY);
    assert.equal(s.netWorthMinor, 0);
    assert.deepEqual(s.byCategory, []);
    assert.deepEqual(s.byCountry, []);
  });

  test('a new country appears in byCountry, in its own currency', () => {
    const data = fresh();
    data.rates.usdTo.JPY = '150';
    data.assets.push({ ...data.assets[0], id: 'asset-jp', country: 'JP', currency: 'JPY', valueMinor: 1_500_000, ownershipPercent: 100, ownership: 'sole', category: 'savings' });
    const s = summarise(data, TODAY);
    // ¥1,500,000 at 150 = $10,000.00
    assert.deepEqual(s.byCountry.find((c) => c.country === 'JP'), { country: 'JP', assetsMinor: 10_000_00, liabilitiesMinor: 0 });
    assert.deepEqual(s.byCountry.map((c) => c.country), ['CO', 'JP', 'UK', 'US']);
    assert.equal(s.assetsMinor, 742_028_48 + 10_000_00);
  });

  test('an item whose currency has no rate is left out of totals and listed', () => {
    const data = fresh();
    const before = summarise(data, TODAY);
    data.assets.push({ ...data.assets[0], id: 'asset-ch', country: 'CH', currency: 'CHF', valueMinor: 50_000_00, ownershipPercent: 100, ownership: 'sole', category: 'savings' });
    const s = summarise(data, TODAY);
    assert.equal(s.assetsMinor, before.assetsMinor);
    assert.deepEqual(s.missingRates, ['CHF']);
    assert.deepEqual(s.unconverted, ['asset-ch']);
    // The country still shows, so the family can see something is there.
    assert.deepEqual(s.byCountry.find((c) => c.country === 'CH'), { country: 'CH', assetsMinor: 0, liabilitiesMinor: 0 });
  });

  test('totals in a currency with three decimals', () => {
    const data = fresh();
    data.rates.usdTo.KWD = '0.3';
    data.settings.reportingCurrency = 'KWD';
    const s = summarise(data, TODAY);
    // Debts: £90,000 → $113,924.05… → at 0.3 KWD = 34,177.215 KWD, i.e. 34177215 fils.
    assert.equal(s.liabilitiesMinor, 34_177_215);
  });
});
