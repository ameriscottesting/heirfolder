import type { Currency, ExchangeRates, NumberStyle } from './types.js';
import { displayDigits, minorDigits } from './world.js';

/**
 * Money helpers. Amounts are always integers in ISO 4217 minor units (cents, pence, centavos,
 * whole yen, thousandths of a Kuwaiti dinar) and exchange rates are decimal strings, so no
 * floating-point arithmetic touches money.
 */

const RATE_SCALE_DIGITS = 6;
const RATE_SCALE = 10n ** BigInt(RATE_SCALE_DIGITS);

/** Thrown when an amount needs converting from or to a currency that has no saved rate. */
export class MissingRateError extends RangeError {
  constructor(readonly currency: Currency) {
    super(`No exchange rate for ${currency}`);
  }
}

/** Whether the saved rates can convert this currency. */
export function hasRate(rates: ExchangeRates, currency: Currency): boolean {
  return currency === 'USD' || typeof rates.usdTo[currency] === 'string' && rates.usdTo[currency] !== '';
}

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

function rateOf(rates: ExchangeRates, currency: Currency): bigint {
  if (currency === 'USD') return RATE_SCALE;
  if (!hasRate(rates, currency)) throw new MissingRateError(currency);
  return parseRate(rates.usdTo[currency]);
}

/**
 * Convert an amount in minor units from one currency to another, allowing for the two having
 * different minor units (100,000 JPY is 100000 units; in USD that's cents, two more digits).
 * Throws MissingRateError when either currency has no saved rate.
 */
export function convertMinor(amountMinor: number, from: Currency, to: Currency, rates: ExchangeRates): number {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('Amount must be a whole number of minor units');
  if (from === to) return amountMinor;
  const shift = minorDigits(to) - minorDigits(from);
  let numerator = BigInt(amountMinor) * rateOf(rates, to);
  let denominator = rateOf(rates, from);
  if (shift > 0) numerator *= 10n ** BigInt(shift);
  else if (shift < 0) denominator *= 10n ** BigInt(-shift);
  return Number(divRound(numerator, denominator));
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

/** The thousands separator and decimal mark of each number style. */
export const NUMBER_STYLE_MARKS: Record<NumberStyle, { group: string; decimal: string }> = {
  dot: { group: ',', decimal: '.' },
  comma: { group: '.', decimal: ',' },
  space: { group: ' ', decimal: ',' },
};

/** How each style writes 1234567.89, for pickers and hints. */
export function numberStyleExample(style: NumberStyle, amount = '1,234,567.89'): string {
  return swapMarks(amount, style);
}

/** Rewrite a number written "1,234.56" in the given style. */
function swapMarks(text: string, style: NumberStyle): string {
  if (style === 'dot') return text;
  const { group, decimal } = NUMBER_STYLE_MARKS[style];
  return text.replace(/[,.]/g, (m) => (m === ',' ? group : decimal));
}

/**
 * Parse a user-typed amount ("1,234.56", "£1,234", "COP 4,500,000", "¥120,000") into minor units of
 * the given currency, in the given number style ("1.234,56" for comma, "1 234,56" for space).
 * Accepts digits with optional thousands separators and no more decimal places than the currency
 * has (2 for most, none for JPY, 3 for KWD). Returns null for anything ambiguous or invalid
 * (e.g. "4.500.000" or "12.345" in the dot style, "-5") rather than guessing.
 */
export function parseAmount(input: string, currency: Currency, style: NumberStyle = 'dot'): number | null {
  const digits = minorDigits(currency);
  const { group, decimal } = NUMBER_STYLE_MARKS[style];
  let cleaned = input.trim()
    // A leading currency code ("COP 4,500,000", "usd5") and/or symbol ("£", "US$", "R$", "€").
    .replace(/^[A-Za-z]{3}(?=[\s\d])\s*/, '')
    .replace(/^[A-Za-z]{0,2}[^\w\s\-(),.]{1,2}\s*/, '');
  // Spreadsheets and phones write the space style with a no-break or narrow no-break space.
  if (style === 'space') cleaned = cleaned.replace(/[\u00a0\u202f]/g, ' ');
  const g = group === '.' ? '\\.' : group;
  const d = decimal === '.' ? '\\.' : decimal;
  const fraction = digits > 0 ? `(${d}\\d{1,${digits}})?` : '';
  if (!new RegExp(`^(\\d{1,3}(${g}\\d{3})+|\\d+)${fraction}$`).test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split(group).join('').split(decimal);
  const minor = Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0') || '0');
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Turn minor units back into an editable string, e.g. 123456 USD → "1234.56" ("1234,56" in the comma style), 120000 JPY → "120000". */
export function minorToInput(amountMinor: number, currency: Currency, style: NumberStyle = 'dot'): string {
  const digits = minorDigits(currency);
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(amountMinor);
  if (digits === 0) return `${sign}${abs}`;
  const unit = 10 ** digits;
  return `${sign}${Math.floor(abs / unit)}${NUMBER_STYLE_MARKS[style].decimal}${String(abs % unit).padStart(digits, '0')}`;
}

/**
 * Display an amount, e.g. formatMoney(123456, 'GBP') → "£1,234.56", formatMoney(450000000, 'COP') →
 * "COP 4,500,000", formatMoney(120000, 'JPY') → "¥120,000", formatMoney(1500, 'KWD') → "KWD 1.500".
 * In the comma style "€1.234,56", in the space style "€1 234,56". The symbol stays in front either
 * way, so amounts line up the same whatever the style.
 */
export function formatMoney(amountMinor: number, currency: Currency, style: NumberStyle = 'dot'): string {
  const stored = minorDigits(currency);
  const shown = Math.min(displayDigits(currency), stored);
  const drop = 10n ** BigInt(stored - shown);
  const roundedMinor = Number(divRound(BigInt(amountMinor), drop) * drop);
  const text = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    currencyDisplay: currency === 'COP' ? 'code' : 'symbol',
    minimumFractionDigits: shown,
    maximumFractionDigits: shown,
  })
    .format(roundedMinor / 10 ** stored)
    .replace(/\u00a0/g, ' ');
  return swapMarks(text, style);
}
