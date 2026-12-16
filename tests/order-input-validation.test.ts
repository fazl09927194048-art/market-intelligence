import test from 'node:test';
import assert from 'node:assert/strict';
import { validateOrderQuantityInput } from '../lib/exchange/order-input-validation';

test('requires exactly one of base quantity or quote quantity', () => {
  assert.doesNotThrow(() => validateOrderQuantityInput(0.01, undefined));
  assert.doesNotThrow(() => validateOrderQuantityInput(undefined, 25));
  assert.throws(() => validateOrderQuantityInput(0.01, 25), /either quantity or quoteOrderQty/);
  assert.throws(() => validateOrderQuantityInput(undefined, undefined), /required/);
});
test('rejects zero, negative and non-finite quantities', () => {
  assert.throws(() => validateOrderQuantityInput(0, undefined), /positive/);
  assert.throws(() => validateOrderQuantityInput(-1, undefined), /positive/);
  assert.throws(() => validateOrderQuantityInput(undefined, Number.NaN), /positive/);
});
test('blocks quoteOrderQty on Futures accounts', () => {
  assert.throws(() => validateOrderQuantityInput(undefined, 20, 'FUTURES'), /Spot-only/);
  assert.doesNotThrow(() => validateOrderQuantityInput(0.002, undefined, 'FUTURES'));
  assert.doesNotThrow(() => validateOrderQuantityInput(undefined, 20, 'SPOT'));
});
