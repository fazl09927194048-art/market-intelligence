import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExchangeEnvironment } from '../lib/exchange/environment';

test('accepts explicit TESTNET and LIVE environments case-insensitively', () => {
  assert.equal(parseExchangeEnvironment('TESTNET'), 'TESTNET');
  assert.equal(parseExchangeEnvironment(' testnet '), 'TESTNET');
  assert.equal(parseExchangeEnvironment('LIVE'), 'LIVE');
  assert.equal(parseExchangeEnvironment('live'), 'LIVE');
});

test('never defaults missing or unknown exchange environment to LIVE', () => {
  for (const value of [undefined, null, '', 'production', 'mainnet', 1, {}, false]) {
    assert.equal(parseExchangeEnvironment(value), null);
  }
});
