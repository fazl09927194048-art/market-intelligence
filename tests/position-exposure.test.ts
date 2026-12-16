import test from 'node:test';
import assert from 'node:assert/strict';
import { isWithinPositionLimit, orderAddsExposure } from '../lib/exchange/position-exposure';

test('treats buy and futures orders as exposure increasing while allowing ordinary spot sells to reduce exposure', () => {
  assert.equal(orderAddsExposure({ droGuard: false, accountType: 'SPOT', side: 'BUY' }), true);
  assert.equal(orderAddsExposure({ droGuard: false, accountType: 'SPOT', side: 'SELL' }), false);
  assert.equal(orderAddsExposure({ droGuard: false, accountType: 'FUTURES', side: 'SELL' }), true);
  assert.equal(orderAddsExposure({ droGuard: true, accountType: 'SPOT', side: 'SELL' }), true);
});

test('enforces the projected account exposure ceiling including existing positions', () => {
  assert.equal(isWithinPositionLimit(400, 100, 500), true);
  assert.equal(isWithinPositionLimit(400, 101, 500), false);
  assert.equal(isWithinPositionLimit(0, 500, 500), true);
});

test('fails closed for negative, zero, NaN and infinite exposure inputs', () => {
  for (const values of [
    [-1, 10, 100],
    [10, 0, 100],
    [10, -1, 100],
    [10, 1, 0],
    [Number.NaN, 1, 100],
    [10, Number.POSITIVE_INFINITY, 100],
    [10, 1, Number.NaN],
  ]) assert.equal(isWithinPositionLimit(values[0], values[1], values[2]), false);
});
