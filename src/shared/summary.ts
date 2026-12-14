import { applyShare, convertMinor, MissingRateError } from './money.js';
import { countryName } from './world.js';
import {
  LIABILITY_CATEGORIES,
  type Country,
  type CountryTotal,
  type Currency,
  type Asset,
  type AssetCategory,
  type NetWorthSummary,
  type VaultData,
} from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days between two YYYY-MM-DD dates (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

export function isLiability(category: AssetCategory): boolean {
  return LIABILITY_CATEGORIES.includes(category);
}

export function needsReview(asset: Asset, today: string, intervalDays: number): boolean {
  return asset.status === 'active' && daysBetween(asset.lastReviewedOn, today) > intervalDays;
}

/**
 * Net worth in the reporting currency. Only active items count, and only your share
 * of jointly owned items. Liabilities are subtracted. Life insurance is reported
 * separately as a payout on death rather than counted as something you own today.
 *
 * Countries appear in byCountry only when an active item is there, A to Z by name. An item whose
 * currency has no exchange rate can't be converted, so it is left out of every total and listed
 * in `unconverted` (with its currency in `missingRates`) for the overview to point out.
 */
export function summarise(data: VaultData, today: string): NetWorthSummary {
  const { settings, rates } = data;
  const target = settings.reportingCurrency;
  const active = data.assets.filter((a) => a.status === 'active');

  const byCountry = new Map<Country, CountryTotal>();
  const missingRates = new Set<Currency>();
  const unconverted: string[] = [];
  const byCategory = new Map<AssetCategory, number>();
  let assetsMinor = 0;
  let liabilitiesMinor = 0;
  let payoutsOnDeathMinor = 0;

  for (const asset of active) {
    const share = applyShare(asset.valueMinor, asset.ownershipPercent);
    let countryTotal = byCountry.get(asset.country);
    if (!countryTotal) {
      countryTotal = { country: asset.country, assetsMinor: 0, liabilitiesMinor: 0 };
      byCountry.set(asset.country, countryTotal);
    }
    let converted: number;
    try {
      converted = convertMinor(share, asset.currency, target, rates);
    } catch (err) {
      if (!(err instanceof MissingRateError)) throw err;
      missingRates.add(err.currency);
      unconverted.push(asset.id);
      continue;
    }
    if (asset.category === 'insurance') {
      // A life policy is worth nothing while you're alive, so it isn't part of net worth.
      payoutsOnDeathMinor += converted;
      continue;
    }
    if (isLiability(asset.category)) {
      liabilitiesMinor += converted;
      countryTotal.liabilitiesMinor += converted;
    } else {
      assetsMinor += converted;
      countryTotal.assetsMinor += converted;
    }
    byCategory.set(asset.category, (byCategory.get(asset.category) ?? 0) + converted);
  }

  return {
    reportingCurrency: target,
    assetsMinor,
    liabilitiesMinor,
    netWorthMinor: assetsMinor - liabilitiesMinor,
    payoutsOnDeathMinor,
    byCountry: [...byCountry.values()].sort((a, b) => countryName(a.country).localeCompare(countryName(b.country), 'en')),
    byCategory: [...byCategory.entries()]
      .map(([category, totalMinor]) => ({ category, totalMinor }))
      .sort((a, b) => b.totalMinor - a.totalMinor),
    needsReview: active.filter((a) => needsReview(a, today, settings.reviewIntervalDays)).map((a) => a.id),
    ratesStale: daysBetween(rates.asOf, today) > settings.rateMaxAgeDays,
    ratesAsOf: rates.asOf,
    missingRates: [...missingRates].sort(),
    unconverted,
  };
}
