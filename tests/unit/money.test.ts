import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  applyShare, convertMinor, divRound, formatMoney, hasRate, minorToInput, MissingRateError, numberStyleExample, parseAmount, parseRate,
} from '../../src/shared/money';
import type { ExchangeRates, NumberStyle } from '../../src/shared/types';

const rates: ExchangeRates = { asOf: '2026-11-28', usdTo: { USD: '1', GBP: '0.79', COP: '4000' } };

describe('divRound', () => {
  const cases: [bigint, bigint, bigint][] = [
    [10n, 4n, 3n], // 2.5 rounds up
    [9n, 4n, 2n], // 2.25 rounds down
    [-10n, 4n, -3n], // half away from zero, also when negative
    [10n, -4n, -3n],
    [0n, 7n, 0n],
  ];
  for (const [n, d, expected] of cases) {
    test(`${n} / ${d} = ${expected}`, () => assert.equal(divRound(n, d), expected));
  }
  test('division by zero throws', () => assert.throws(() => divRound(1n, 0n), RangeError));
});

describe('parseRate', () => {
  test('parses whole and decimal rates', () => {
    assert.equal(parseRate('1'), 1_000_000n);
    assert.equal(parseRate('0.79'), 790_000n);
    assert.equal(parseRate(' 4012.123456 '), 4_012_123_456n);
  });
  for (const bad of ['', '0', '0.000000', '-1', '1e3', 'abc', '1.2.3', '1.1234567']) {
    test(`rejects "${bad}"`, () => assert.throws(() => parseRate(bad), RangeError));
  }
});

describe('convertMinor', () => {
  test('same currency is unchanged', () => assert.equal(convertMinor(12_345, 'GBP', 'GBP', rates), 12_345));
  test('GBP to USD', () => assert.equal(convertMinor(79_00, 'GBP', 'USD', rates), 100_00));
  test('USD to COP', () => assert.equal(convertMinor(1_00, 'USD', 'COP', rates), 4_000_00));
  test('COP to GBP goes through USD without drift', () => {
    // COP 4,000,000 = USD 1,000 = GBP 790
    assert.equal(convertMinor(4_000_000_00, 'COP', 'GBP', rates), 790_00);
  });
  test('rounds half away from zero to the nearest minor unit', () => {
    // £1.00 / 0.79 = $1.265822... → $1.27
    assert.equal(convertMinor(1_00, 'GBP', 'USD', rates), 1_27);
  });
  test('handles a large Colombian property value', () => {
    // COP 650,000,000 at 4,000 = USD 162,500
    assert.equal(convertMinor(650_000_000_00, 'COP', 'USD', rates), 162_500_00);
  });
  test('refuses fractional minor units', () => {
    assert.throws(() => convertMinor(1.5, 'USD', 'GBP', rates), RangeError);
  });
});

describe('applyShare', () => {
  test('100% is the whole amount', () => assert.equal(applyShare(12_345, 100), 12_345));
  test('50% of an odd amount rounds half up', () => assert.equal(applyShare(1_01, 50), 51));
  test('33.33% share', () => assert.equal(applyShare(300_00, 33.33), 99_99));
  for (const bad of [0, -5, 100.01, Number.NaN]) {
    test(`rejects ${bad}%`, () => assert.throws(() => applyShare(100, bad), RangeError));
  }
});

describe('parseAmount', () => {
  const valid: [string, number][] = [
    ['0', 0],
    ['1234', 1_234_00],
    ['1,234.5', 1_234_50],
    ['1,234,567.89', 1_234_567_89],
    ['£250,000', 250_000_00],
    ['$12.30', 12_30],
    ['COP 4,500,000', 4_500_000_00],
    ['  42  ', 42_00],
  ];
  for (const [input, expected] of valid) {
    test(`"${input}" → ${expected}`, () => assert.equal(parseAmount(input, 'USD'), expected));
  }
  // European-style separators and other ambiguous input are rejected rather than guessed.
  for (const input of ['', 'abc', '-5', '1.234', '4.500.000', '1,23', '12,34.56', '1.2.3', '1e5', '١٢٣']) {
    test(`rejects "${input}"`, () => assert.equal(parseAmount(input, 'USD'), null));
  }
});

describe('formatting', () => {
  test('USD and GBP show cents/pence', () => {
    assert.equal(formatMoney(123_456, 'USD'), '$1,234.56');
    assert.equal(formatMoney(123_456, 'GBP'), '£1,234.56');
  });
  test('COP is shown without centavos, rounded', () => {
    assert.equal(formatMoney(4_500_000_00, 'COP'), 'COP 4,500,000');
    assert.equal(formatMoney(150, 'COP'), 'COP 2');
  });
  test('negative amounts', () => assert.equal(formatMoney(-5_00, 'USD'), '-$5.00'));
  test('minorToInput round-trips with parseAmount', () => {
    for (const n of [0, 5, 1_00, 123_456_78]) assert.equal(parseAmount(minorToInput(n, 'USD'), 'USD'), n);
  });
});

describe('currencies with other decimal places', () => {
  // 1 USD buys 150 JPY and 0.3 KWD.
  const world: ExchangeRates = { asOf: '2026-11-28', usdTo: { USD: '1', JPY: '150', KWD: '0.3', EUR: '0.9' } };

  test('JPY has no minor units: ¥15,000 is 15000 units and $100.00 is 10000 cents', () => {
    assert.equal(convertMinor(15_000, 'JPY', 'USD', world), 100_00);
    assert.equal(convertMinor(100_00, 'USD', 'JPY', world), 15_000);
  });
  test('KWD has three: 30.000 KWD is 30000 fils and $100.00', () => {
    assert.equal(convertMinor(30_000, 'KWD', 'USD', world), 100_00);
    assert.equal(convertMinor(100_00, 'USD', 'KWD', world), 30_000);
  });
  test('JPY to KWD crosses both differences', () => {
    // ¥15,000 = $100 = 30.000 KWD
    assert.equal(convertMinor(15_000, 'JPY', 'KWD', world), 30_000);
    assert.equal(convertMinor(30_000, 'KWD', 'JPY', world), 15_000);
  });
  test('rounds to the nearest whole yen', () => {
    // $0.01 = ¥1.5 → ¥2 (half away from zero)
    assert.equal(convertMinor(1, 'USD', 'JPY', world), 2);
  });
  test('a currency with no rate throws MissingRateError naming it', () => {
    assert.throws(() => convertMinor(1_00, 'CHF', 'USD', world), (err: unknown) => err instanceof MissingRateError && err.currency === 'CHF');
    assert.throws(() => convertMinor(1_00, 'USD', 'CHF', world), MissingRateError);
  });
  test('the same currency needs no rate', () => assert.equal(convertMinor(5_00, 'CHF', 'CHF', world), 5_00));
  test('hasRate: USD always, others only when saved', () => {
    assert.equal(hasRate({ asOf: '2026-01-01', usdTo: {} }, 'USD'), true);
    assert.equal(hasRate(world, 'EUR'), true);
    assert.equal(hasRate(world, 'CHF'), false);
  });

  const parsed: [string, string, number][] = [
    ['120,000', 'JPY', 120_000],
    ['¥120,000', 'JPY', 120_000],
    ['JPY 5', 'JPY', 5],
    ['1,234.567', 'KWD', 1_234_567],
    ['1.5', 'KWD', 1_500],
    ['€1,234.56', 'EUR', 1_234_56],
    ['R$ 10.50', 'BRL', 10_50],
    ['US$5', 'USD', 5_00],
  ];
  for (const [input, currency, expected] of parsed) {
    test(`parseAmount("${input}", ${currency}) → ${expected}`, () => assert.equal(parseAmount(input, currency), expected));
  }
  for (const [input, currency] of [['1.5', 'JPY'], ['120.000', 'JPY'], ['1.2345', 'KWD'], ['-¥5', 'JPY'], ['€-5', 'EUR']] as const) {
    test(`parseAmount rejects "${input}" in ${currency}`, () => assert.equal(parseAmount(input, currency), null));
  }

  test('minorToInput uses the currency\'s decimals and round-trips', () => {
    assert.equal(minorToInput(120_000, 'JPY'), '120000');
    assert.equal(minorToInput(1_234_567, 'KWD'), '1234.567');
    assert.equal(minorToInput(5, 'KWD'), '0.005');
    for (const [n, c] of [[0, 'JPY'], [7, 'JPY'], [5, 'KWD'], [1_234_567, 'KWD'], [99, 'EUR']] as const) {
      assert.equal(parseAmount(minorToInput(n, c), c), n);
    }
  });

  test('formatMoney shows each currency\'s own decimals', () => {
    assert.equal(formatMoney(120_000, 'JPY'), '¥120,000');
    assert.equal(formatMoney(1_500, 'KWD'), 'KWD 1.500');
    assert.equal(formatMoney(1_234_56, 'EUR'), '€1,234.56');
  });
  test('formatMoney rounds where fewer digits are shown than stored', () => {
    // IQD stores 3 decimals but is written without them.
    assert.equal(formatMoney(1_500, 'IQD'), 'IQD 2');
  });
});

describe('number styles', () => {
  const styled: [string, NumberStyle, string, number][] = [
    ['1.234,56', 'comma', 'EUR', 1_234_56],
    ['€1.234.567,8', 'comma', 'EUR', 1_234_567_80],
    ['COP 4.500.000', 'comma', 'COP', 4_500_000_00],
    ['120.000', 'comma', 'JPY', 120_000],
    ['1.234,567', 'comma', 'KWD', 1_234_567],
    ['1 234,56', 'space', 'EUR', 1_234_56],
    ['1\u00a0234\u00a0567,89', 'space', 'EUR', 1_234_567_89],
    ['1\u202f234,5', 'space', 'EUR', 1_234_50],
    ['42', 'space', 'EUR', 42_00],
  ];
  for (const [input, style, currency, expected] of styled) {
    test(`parseAmount(${JSON.stringify(input)}, ${currency}, ${style}) → ${expected}`, () => assert.equal(parseAmount(input, currency, style), expected));
  }
  // The other styles' way of writing is refused rather than misread.
  for (const [input, style] of [['1,234.56', 'comma'], ['1.234,56', 'dot'], ['1.234,56', 'space'], ['12,345', 'comma'], ['1 234.56', 'space']] as const) {
    test(`parseAmount refuses ${JSON.stringify(input)} in the ${style} style`, () => assert.equal(parseAmount(input, 'EUR', style), null));
  }

  test('formatMoney in each style', () => {
    assert.equal(formatMoney(1_234_567_89, 'EUR', 'dot'), '€1,234,567.89');
    assert.equal(formatMoney(1_234_567_89, 'EUR', 'comma'), '€1.234.567,89');
    assert.equal(formatMoney(1_234_567_89, 'EUR', 'space'), '€1 234 567,89');
    assert.equal(formatMoney(4_500_000_00, 'COP', 'comma'), 'COP 4.500.000');
    assert.equal(formatMoney(1_500, 'KWD', 'comma'), 'KWD 1,500');
    assert.equal(formatMoney(-5_00, 'USD', 'comma'), '-$5,00');
  });

  test('minorToInput round-trips in every style', () => {
    for (const style of ['dot', 'comma', 'space'] as const) {
      for (const [n, c] of [[0, 'EUR'], [1_234_56, 'EUR'], [7, 'JPY'], [1_234_567, 'KWD']] as const) {
        assert.equal(parseAmount(minorToInput(n, c, style), c, style), n, `${n} ${c} ${style}`);
      }
    }
    assert.equal(minorToInput(1_234_56, 'EUR', 'comma'), '1234,56');
  });

  test('examples for the picker', () => {
    assert.equal(numberStyleExample('dot'), '1,234,567.89');
    assert.equal(numberStyleExample('comma'), '1.234.567,89');
    assert.equal(numberStyleExample('space'), '1 234 567,89');
  });
});
