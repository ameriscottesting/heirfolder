import type { Currency, ExchangeRates } from './types.js';

/**
 * Money helpers. Amounts are always integers in minor units (cents, pence, centavos)
 * and exchange rates are decimal strings, so no floating-point arithmetic touches money.
 */

const RATE_SCALE_DIGITS = 6;
const RATE_SCALE = 10n ** BigInt(RATE_SCALE_DIGITS);

/** Digits shown when displaying each currency. COP is shown without centavos, as Colombians write it. */
export const DISPLAY_DECIMALS: Record<Currency, number> = { USD: 2, GBP: 2, COP: 0 };

/** Divide two BigInts, rounding half away from zero. */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError('Division by zero');
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  const r = n % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

/** Parse a positive decimal rate like "4012.5" into a scaled BigInt. */
export function parseRate(rate: string): bigint {
  const trimmed = rate.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new RangeError(`Invalid exchange rate: "${rate}"`);
  const [whole, frac = ''] = trimmed.split('.');
  if (frac.length > RATE_SCALE_DIGITS) {
    throw new RangeError(`Exchange rate has more than ${RATE_SCALE_DIGITS} decimal places: "${rate}"`);
  }
  const scaled = BigInt(whole) * RATE_SCALE + BigInt(frac.padEnd(RATE_SCALE_DIGITS, '0'));
  if (scaled === 0n) throw new RangeError('Exchange rate must be greater than zero');
  return scaled;
}

/**
 * Turn a rate a rate service sent as a JSON number (e.g. 0.790123456 or 4012.5) into the
 * decimal string the vault stores, rounded half away from zero to the 6 decimal places
 * parseRate accepts. Works on the number's shortest decimal form, not on float maths.
 */
export function toRateString(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Invalid exchange rate: ${String(value)}`);
  }
  // Very small numbers print as "5e-7"; spell them out (12 places is plenty to round to 6).
  const text = /e-/.test(String(value)) ? value.toFixed(12) : String(value);
  if (!/^\d+(\.\d+)?$/.test(text)) throw new RangeError(`Exchange rate is too large: ${text}`);
  const [whole, frac = ''] = text.split('.');
  const digits = BigInt(whole + frac);
  const scaled = divRound(digits * RATE_SCALE, 10n ** BigInt(frac.length));
  if (scaled === 0n) throw new RangeError(`Exchange rate rounds to zero: ${text}`);
  const intPart = scaled / RATE_SCALE;
  const fracPart = String(scaled % RATE_SCALE).padStart(RATE_SCALE_DIGITS, '0').replace(/0+$/, '');
  return fracPart ? `${intPart}.${fracPart}` : String(intPart);
}

/** Convert an amount in minor units from one currency to another. */
export function convertMinor(amountMinor: number, from: Currency, to: Currency, rates: ExchangeRates): number {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('Amount must be a whole number of minor units');
  if (from === to) return amountMinor;
  const fromRate = parseRate(rates.usdTo[from]);
  const toRate = parseRate(rates.usdTo[to]);
  return Number(divRound(BigInt(amountMinor) * toRate, fromRate));
}

/** Apply an ownership share (1–100%) to an amount, rounding to the nearest minor unit. */
export function applyShare(amountMinor: number, percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
    throw new RangeError('Ownership percent must be greater than 0 and at most 100');
  }
  // Percent may have up to 2 decimals (e.g. 33.33), so scale by 10,000.
  const scaledPercent = BigInt(Math.round(percent * 100));
  return Number(divRound(BigInt(amountMinor) * scaledPercent, 10_000n));
}

/**
 * Parse a user-typed amount ("1,234.56", "£1,234", "COP 4,500,000") into minor units.
 * Accepts digits with optional comma thousands separators and up to 2 decimal places.
 * Returns null for anything ambiguous or invalid (e.g. "4.500.000", "-5", "12.345")
 * rather than guessing.
 */
export function parseAmount(input: string): number | null {
  const cleaned = input.trim().replace(/^[£$]|^COP\s*|^USD\s*|^GBP\s*/i, '').trim();
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.replace(/,/g, '').split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Turn minor units back into an editable string, e.g. 123456 → "1234.56". */
export function minorToInput(amountMinor: number): string {
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(amountMinor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Display an amount, e.g. formatMoney(123456, 'GBP') → "£1,234.56", formatMoney(450000000, 'COP') → "COP 4,500,000". */
export function formatMoney(amountMinor: number, currency: Currency): string {
  const decimals = DISPLAY_DECIMALS[currency];
  const roundedMinor = decimals === 2 ? amountMinor : Number(divRound(BigInt(amountMinor), 100n)) * 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    currencyDisplay: currency === 'COP' ? 'code' : 'symbol',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
    .format(roundedMinor / 100)
    .replace(/ /g, ' ');
}
