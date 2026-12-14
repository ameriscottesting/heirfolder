import type { VaultData } from '../shared/types.js';

/**
 * Placeholder rates are dated long ago on purpose: they're rough, so the "rates are out of date"
 * warning shows until real ones arrive, and the owner's first sign-in replaces them automatically
 * (the rate updater only saves rates newer than the ones already in the vault).
 */
export const PLACEHOLDER_RATES_DATE = '2000-01-01';

/** A brand-new, empty vault. */
export function buildEmptyVault(ownerName: string): VaultData {
  return {
    schemaVersion: 1,
    settings: { ownerName, reportingCurrency: 'USD', reviewIntervalDays: 180, rateMaxAgeDays: 30 },
    rates: { asOf: PLACEHOLDER_RATES_DATE, usdTo: { USD: '1', GBP: '0.79', COP: '4000' } },
    assets: [],
    contacts: [],
    documents: [],
    guideSteps: [],
  };
}
