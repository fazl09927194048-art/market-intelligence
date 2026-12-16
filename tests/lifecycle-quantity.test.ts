import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRequestedBaseQuantity } from '../lib/exchange/lifecycle-quantity';

test('prefers the explicit base quantity recorded on the exchange order', () => {
  assert.equal(resolveRequestedBaseQuantity('0.25', '0.20'), 0.25);
});
test('falls back to the trade original base quantity for quote-sized orders', () => {
  assert.equal(resolveRequestedBaseQuantity(null, '0.0042'), 0.0042);
  assert.equal(resolveRequestedBaseQuantity(undefined, 0.003), 0.003);
});
test('returns zero only when neither source contains a positive finite base quantity', () => {
  assert.equal(resolveRequestedBaseQuantity(null, null), 0);
  assert.equal(resolveRequestedBaseQuantity('NaN', '0'), 0);
  assert.equal(resolveRequestedBaseQuantity(-1, -2), 0);
});
