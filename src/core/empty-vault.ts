import type { NumberStyle, VaultData } from '../shared/types.js';

/**
 * A new vault's rates are dated long ago on purpose, so the "rates are out of date" warning shows
 * until real ones arrive, and the owner's first sign-in replaces them automatically (the rate
 * updater only saves rates newer than the ones already in the vault).
 */
export const PLACEHOLDER_RATES_DATE = '2000-01-01';

/**
 * A brand-new, empty vault, with totals in the given currency. It starts with no exchange rates
 * but USD's: rates for the currencies you use arrive on the first sign-in (on Windows) or are
 * typed in under Settings. Until then, items in another currency are listed as left out of totals.
 */
export function buildEmptyVault(ownerName: string, reportingCurrency = 'USD', numberStyle: NumberStyle = 'dot'): VaultData {
  return {
    schemaVersion: 1,
    settings: { ownerName, reportingCurrency, numberStyle, reviewIntervalDays: 180, rateMaxAgeDays: 30 },
    rates: { asOf: PLACEHOLDER_RATES_DATE, usdTo: { USD: '1' } },
    assets: [],
    contacts: [],
    documents: [],
    guideSteps: [],
  };
}
