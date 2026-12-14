import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpenInterestObservation } from '../lib/market-advanced';

test('uses the exchange observation timestamp for open interest', () => {
  const observedAt = 1_797_120_000_000;
  assert.deepEqual(parseOpenInterestObservation({ openInterest: '123.45', time: observedAt }), {
    value: 123.45,
    time: observedAt,
  });
});

test('does not invent an observation timestamp when the exchange omits it', () => {
  assert.deepEqual(parseOpenInterestObservation({ openInterest: '123.45' }), {
    value: 123.45,
    time: null,
  });
});

test('rejects malformed open-interest payloads', () => {
  assert.deepEqual(parseOpenInterestObservation(null), { value: null, time: null });
  assert.deepEqual(parseOpenInterestObservation([]), { value: null, time: null });
  assert.deepEqual(parseOpenInterestObservation({ openInterest: 'not-a-number', time: 'invalid' }), {
    value: null,
    time: null,
  });
});
