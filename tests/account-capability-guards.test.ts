import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSpotOnlyTradeCommand } from '../lib/exchange/account-capability-guards';

test('allows Spot-only trade commands for Spot accounts', () => {
  assert.doesNotThrow(() => assertSpotOnlyTradeCommand('SPOT', 'protection placement'));
});

test('fails closed for Futures accounts across Spot-only trade commands', () => {
  for (const operation of ['protection placement', 'stop adjustment', 'position close']) {
    assert.throws(
      () => assertSpotOnlyTradeCommand('FUTURES', operation),
      /Futures account is not supported.*dedicated Futures position executor/,
    );
  }
});
