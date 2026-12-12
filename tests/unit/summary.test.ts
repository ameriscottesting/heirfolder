import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDemoVault } from '../../src/server/demo-data';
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

  // Expected figures worked out by hand from src/server/demo-data.ts at GBP 0.79, COP 4000:
  //   US: checking 12,500 × 50% = 6,250; 401(k) 185,000                       = 191,250.00
  //   UK: flat £240,000 → 303,797.47; pension £62,000 → 78,481.01             = 382,278.48
  //   CO: apartment COP 650m → 162,500; savings COP 24m → 6,000               = 168,500.00
  //   Debts: mortgage £90,000 → 113,924.05.  Life insurance 500,000 is a payout, not an asset.
  test('total assets', () => assert.equal(summary.assetsMinor, 742_028_48));
  test('total debts', () => assert.equal(summary.liabilitiesMinor, 113_924_05));
  test('net worth', () => assert.equal(summary.netWorthMinor, 628_104_43));
  test('life insurance is reported separately', () => assert.equal(summary.payoutsOnDeathMinor, 500_000_00));
  test('per-country totals', () => {
    assert.deepEqual(summary.byCountry, [
      { country: 'US', assetsMinor: 191_250_00, liabilitiesMinor: 0 },
      { country: 'UK', assetsMinor: 382_278_48, liabilitiesMinor: 113_924_05 },
      { country: 'CO', assetsMinor: 168_500_00, liabilitiesMinor: 0 },
    ]);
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

  test('an empty vault is all zeros', () => {
    const data = fresh();
    data.assets = [];
    const s = summarise(data, TODAY);
    assert.equal(s.netWorthMinor, 0);
    assert.deepEqual(s.byCategory, []);
  });
});
