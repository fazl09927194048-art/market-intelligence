import test from 'node:test';
import assert from 'node:assert/strict';
import { reconnectDelayMs, shouldResetReconnectAttempts } from '../lib/connection-resilience';

test('reconnect delay grows exponentially, applies bounded jitter and caps at 60 seconds', () => {
  assert.equal(reconnectDelayMs(1, () => 0.5), 1_000);
  assert.equal(reconnectDelayMs(2, () => 0), 1_500);
  assert.equal(reconnectDelayMs(2, () => 1), 2_500);
  assert.equal(reconnectDelayMs(20, () => 1), 60_000);
});

test('rejects invalid reconnect attempts and clamps invalid random samples safely', () => {
  assert.throws(() => reconnectDelayMs(0), /positive safe integer/i);
  assert.equal(reconnectDelayMs(1, () => Number.NaN), 1_000);
  assert.equal(reconnectDelayMs(1, () => 9), 1_250);
  assert.equal(reconnectDelayMs(1, () => -9), 750);
});

test('reconnect attempts reset only after a stable open interval', () => {
  assert.equal(shouldResetReconnectAttempts(29_999), false);
  assert.equal(shouldResetReconnectAttempts(30_000), true);
  assert.equal(shouldResetReconnectAttempts(Number.NaN), false);
});
