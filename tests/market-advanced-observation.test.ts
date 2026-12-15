import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCandleObservation, parseOpenInterestObservation, parseOrderBookLevel, parseOrderBookSnapshot, selectPrimaryMicrostructure } from '../lib/market-advanced';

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

test('requires strictly positive order-book prices and sizes', () => {
  assert.deepEqual(parseOrderBookLevel(['100.5', '2']), { price: 100.5, quantity: 2 });
  assert.equal(parseOrderBookLevel(['100.5', '0']), null);
  assert.equal(parseOrderBookLevel(['0', '2']), null);
  assert.equal(parseOrderBookLevel(['-1', '2']), null);
  assert.equal(parseOrderBookLevel(['not-a-price', '2']), null);
});

test('never substitutes Spot order-book or trades into Futures microstructure', () => {
  const spot = { price: 100, candles: [], orderBook: { bids: [{ price: 99, quantity: 5 }], asks: [{ price: 101, quantity: 4 }], lastUpdateId: 10 }, trades: [{ id: 1, price: 100, quantity: 2, time: 1_797_120_000_000, isBuyerMaker: false }] };
  const futures = { price: null, candles: [], orderBook: { bids: [], asks: [], lastUpdateId: null }, trades: [], fundingRate: null, fundingTime: null, openInterest: null, openInterestTime: null, liquidations: [] };
  const selected = selectPrimaryMicrostructure({ spot, futures });
  assert.equal(selected.complete, false);
  assert.deepEqual(selected.orderBook, futures.orderBook);
  assert.deepEqual(selected.trades, []);
  assert.notDeepEqual(selected.orderBook, spot.orderBook);
});

test('accepts a complete ordered non-crossed depth snapshot', () => {
  assert.deepEqual(parseOrderBookSnapshot({
    lastUpdateId: 123,
    bids: [['101', '2'], ['100', '3']],
    asks: [['102', '4'], ['103', '5']],
  }), {
    lastUpdateId: 123,
    bids: [{ price: 101, quantity: 2 }, { price: 100, quantity: 3 }],
    asks: [{ price: 102, quantity: 4 }, { price: 103, quantity: 5 }],
  });
});

test('rejects incomplete, unordered, crossed, or malformed depth snapshots', () => {
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1, bids: [], asks: [['102', '1']] }));
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1, bids: [['100', '1']], asks: [] }));
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1, bids: [['99', '1'], ['100', '1']], asks: [['102', '1']] }));
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1, bids: [['100', '1']], asks: [['100', '1']] }));
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1, bids: [['99', '0']], asks: [['102', '1']] }));
  assert.throws(() => parseOrderBookSnapshot({ lastUpdateId: 1.5, bids: [['99', '1']], asks: [['102', '1']] }));
});
