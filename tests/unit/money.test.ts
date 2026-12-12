import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { applyShare, convertMinor, divRound, formatMoney, minorToInput, parseAmount, parseRate } from '../../src/shared/money';
import type { ExchangeRates } from '../../src/shared/types';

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
    test(`"${input}" → ${expected}`, () => assert.equal(parseAmount(input), expected));
  }
  // European-style separators and other ambiguous input are rejected rather than guessed.
  for (const input of ['', 'abc', '-5', '1.234', '4.500.000', '1,23', '12,34.56', '1.2.3', '1e5', '١٢٣']) {
    test(`rejects "${input}"`, () => assert.equal(parseAmount(input), null));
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
    for (const n of [0, 5, 1_00, 123_456_78]) assert.equal(parseAmount(minorToInput(n)), n);
  });
});
