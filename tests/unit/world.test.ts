import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  COUNTRY_LIST, CURRENCY_LIST, countryFlag, countryName, currencyName, displayDigits, isCountryCode, isCurrencyCode,
  localCurrency, minorDigits,
} from '../../src/shared/world';

describe('currency list', () => {
  test('has every current ISO 4217 currency once', () => {
    const codes = CURRENCY_LIST.map((c) => c.code);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.length >= 150, `only ${codes.length} currencies`);
    for (const code of codes) assert.match(code, /^[A-Z]{3}$/);
  });
  test('the original three are still there', () => {
    for (const code of ['USD', 'GBP', 'COP']) assert.ok(isCurrencyCode(code), code);
  });
  test('rejects made-up, lower-case and withdrawn codes', () => {
    for (const code of ['usd', 'ABC', 'HRK', 'BGN', '', 'US', 42]) assert.equal(isCurrencyCode(code), false, String(code));
  });
  test('minor units follow ISO 4217', () => {
    assert.equal(minorDigits('USD'), 2);
    assert.equal(minorDigits('COP'), 2);
    assert.equal(minorDigits('JPY'), 0);
    assert.equal(minorDigits('KRW'), 0);
    assert.equal(minorDigits('KWD'), 3);
    assert.equal(minorDigits('BHD'), 3);
  });
  test('an unknown code falls back to 2 digits', () => assert.equal(minorDigits('ZZZ'), 2));
  test('COP is shown without centavos, as before', () => assert.equal(displayDigits('COP'), 0));
  test('display never shows more digits than are stored', () => {
    for (const c of CURRENCY_LIST) assert.ok(c.displayDigits <= c.minorDigits, c.code);
  });
  test('names', () => {
    assert.equal(currencyName('EUR'), 'Euro');
    assert.equal(currencyName('ZZZ'), 'ZZZ');
  });
});

describe('country list', () => {
  test('has every country once, sorted by name', () => {
    const codes = COUNTRY_LIST.map((c) => c.code);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.length >= 245, `only ${codes.length} countries`);
    const names = COUNTRY_LIST.map((c) => c.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  });
  test('the United Kingdom stays "UK" so existing vaults keep working; GB is not a second code', () => {
    assert.equal(countryName('UK'), 'United Kingdom');
    assert.equal(isCountryCode('GB'), false);
  });
  test('every country currency is a known currency', () => {
    for (const c of COUNTRY_LIST) if (c.currency) assert.ok(isCurrencyCode(c.currency), `${c.code} → ${c.currency}`);
  });
  test('local currencies', () => {
    assert.equal(localCurrency('CO'), 'COP');
    assert.equal(localCurrency('UK'), 'GBP');
    assert.equal(localCurrency('FR'), 'EUR');
    assert.equal(localCurrency('JP'), 'JPY');
    assert.equal(localCurrency('AQ'), undefined);
  });
  test('flags', () => {
    assert.equal(countryFlag('CO'), '🇨🇴');
    assert.equal(countryFlag('UK'), '🇬🇧');
    assert.equal(countryFlag('xx'), '');
  });
});
