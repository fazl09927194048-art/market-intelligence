import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExchangeNumber } from '../lib/exchange/strict-number';

test('preserves explicit zero while rejecting absent or blank exchange values', () => {
  assert.equal(parseExchangeNumber(0), 0);
  assert.equal(parseExchangeNumber('0'), 0);
  assert.equal(parseExchangeNumber(null), null);
  assert.equal(parseExchangeNumber(undefined), null);
  assert.equal(parseExchangeNumber(''), null);
  assert.equal(parseExchangeNumber('   '), null);
});

test('rejects non-finite and non-numeric exchange values', () => {
  assert.equal(parseExchangeNumber('NaN'), null);
  assert.equal(parseExchangeNumber('Infinity'), null);
  assert.equal(parseExchangeNumber('not-a-number'), null);
  assert.equal(parseExchangeNumber(true), null);
  assert.equal(parseExchangeNumber({}), null);
});

test('parses valid signed decimal position amounts', () => {
  assert.equal(parseExchangeNumber('0.00125'), 0.00125);
  assert.equal(parseExchangeNumber('-0.5'), -0.5);
});
