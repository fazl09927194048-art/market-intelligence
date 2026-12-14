import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCandleObservation, parseOpenInterestObservation, parseOrderBookLevel } from '../lib/market-advanced';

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

test('accepts structurally consistent exchange OHLCV observations', () => {
  const row = [1_797_120_000_000, 100, 105, 98, 103, 42, 1_797_120_059_999];
  assert.deepEqual(parseCandleObservation(row), { openTime: row[0], open: 100, high: 105, low: 98, close: 103, volume: 42, closeTime: row[6] });
});

test('rejects malformed OHLC ranges and invalid candle time windows', () => {
  const base = [1_797_120_000_000, 100, 105, 98, 103, 42, 1_797_120_059_999];
  assert.equal(parseCandleObservation([base[0], 100, 101, 98, 103, 42, base[6]]), null);
  assert.equal(parseCandleObservation([base[0], 100, 105, 102, 103, 42, base[6]]), null);
  assert.equal(parseCandleObservation([base[0], 100, 105, 98, 103, 42, base[0]]), null);
  assert.equal(parseCandleObservation([base[0], 100, 105, 98, 103, -1, base[6]]), null);
});

test('requires a strictly positive order-book price while allowing zero size', () => {
  assert.deepEqual(parseOrderBookLevel(['100.5', '2']), { price: 100.5, quantity: 2 });
  assert.deepEqual(parseOrderBookLevel(['100.5', '0']), { price: 100.5, quantity: 0 });
  assert.equal(parseOrderBookLevel(['0', '2']), null);
  assert.equal(parseOrderBookLevel(['-1', '2']), null);
  assert.equal(parseOrderBookLevel(['not-a-price', '2']), null);
});
