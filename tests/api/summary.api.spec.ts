import { test, expect } from './api-fixtures';
import type { NetWorthSummary } from '../../src/shared/types';

/**
 * Other tests add and remove items in parallel, so exact totals are checked in the
 * baseline project and in unit tests. Here we check rules that must hold for ANY data.
 */
test.describe('Summary invariants', () => {
  test('totals always add up', async ({ owner }) => {
    const s = (await (await owner.get('/api/summary')).json()) as NetWorthSummary;
    expect(s.netWorthMinor).toBe(s.assetsMinor - s.liabilitiesMinor);
    expect(s.byCountry.reduce((t, c) => t + c.assetsMinor, 0)).toBe(s.assetsMinor);
    expect(s.byCountry.reduce((t, c) => t + c.liabilitiesMinor, 0)).toBe(s.liabilitiesMinor);
    for (const value of [s.assetsMinor, s.liabilitiesMinor, s.payoutsOnDeathMinor]) {
      expect(Number.isSafeInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });

  test('categories are sorted from largest to smallest', async ({ owner }) => {
    const s = (await (await owner.get('/api/summary')).json()) as NetWorthSummary;
    const totals = s.byCategory.map((c) => c.totalMinor);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
    expect(s.byCategory.some((c) => c.category === 'insurance')).toBe(false);
  });

  test('family sees the same summary as the owner', async ({ owner, family }) => {
    // Retried briefly in case a parallel test changes the data between the two requests.
    await expect(async () => {
      const [a, b] = await Promise.all([owner.get('/api/summary'), family.get('/api/summary')]);
      expect(await b.json()).toEqual(await a.json());
    }).toPass({ timeout: 5_000 });
  });
});
