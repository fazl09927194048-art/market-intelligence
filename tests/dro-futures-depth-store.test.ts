import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFuturesDepthHeartbeat, validatePersistedFuturesDepthLevels } from '../lib/dro-futures-depth-store';

const now = 1_800_000_000_000;
const payload = (overrides: Record<string, unknown> = {}) => ({
  collectorId: 'test-depth-worker',
  at: now,
  connected: true,
  books: [{
    symbol: 'BTCUSDT',
    status: 'synchronized',
    lastUpdateId: 123,
    lastReceivedAtMs: now - 100,
    bids: [{ price: 99, quantity: 2 }, { price: 98, quantity: 1 }],
    asks: [{ price: 101, quantity: 3 }, { price: 102, quantity: 4 }],
  }],
  ...overrides,
});

test('accepts a fresh ordered synchronized Futures depth heartbeat', () => {
  const result = parseFuturesDepthHeartbeat(payload(), now);
  assert.equal(result.books[0].status, 'synchronized');
  assert.equal(result.books[0].lastUpdateId, 123);
  assert.equal(result.books[0].bids[0].price, 99);
});

test('rejects stale synchronized books instead of persisting old levels', () => {
  const value = payload() as any;
  value.books[0].lastReceivedAtMs = now - 10_001;
  assert.throws(() => parseFuturesDepthHeartbeat(value, now), /stale/i);
});

test('rejects crossed, unordered and excessive books', () => {
  const crossed = payload() as any;
  crossed.books[0].asks[0].price = 99;
  assert.throws(() => parseFuturesDepthHeartbeat(crossed, now), /crossed|locked/i);

  const unordered = payload() as any;
  unordered.books[0].bids.reverse();
  assert.throws(() => parseFuturesDepthHeartbeat(unordered, now), /unordered/i);

  const tooMany = payload() as any;
  tooMany.books[0].bids = Array.from({ length: 101 }, (_, i) => ({ price: 200 - i, quantity: 1 }));
  assert.throws(() => parseFuturesDepthHeartbeat(tooMany, now), /at most 100/i);
});

test('recovery-required heartbeat must not carry stale sequence IDs or levels', () => {
  const value = payload() as any;
  value.books[0] = {
    symbol: 'BTCUSDT', status: 'recovery_required',
    lastUpdateId: null, lastReceivedAtMs: null, bids: [], asks: [],
  };
  assert.equal(parseFuturesDepthHeartbeat(value, now).books[0].status, 'recovery_required');
  value.books[0].bids = [{ price: 99, quantity: 1 }];
  assert.throws(() => parseFuturesDepthHeartbeat(value, now), /must not retain/i);
});

test('rejects symbols outside the configured worker allowlist and duplicate symbols', () => {
  const unknown = payload() as any;
  unknown.books[0].symbol = 'DOGEUSDT';
  assert.throws(() => parseFuturesDepthHeartbeat(unknown, now), /not allowed/i);

  const duplicate = payload() as any;
  duplicate.books.push({ ...duplicate.books[0] });
  assert.throws(() => parseFuturesDepthHeartbeat(duplicate, now), /duplicated/i);
});


test('persisted depth validation rejects corrupted or crossed database levels', () => {
  const valid = validatePersistedFuturesDepthLevels(
    [{ price: 99, quantity: 1 }, { price: 98, quantity: 2 }],
    [{ price: 101, quantity: 1 }, { price: 102, quantity: 2 }],
  );
  assert.equal(valid.valid, true);
  assert.equal(valid.bids.length, 2);

  const crossed = validatePersistedFuturesDepthLevels(
    [{ price: 102, quantity: 1 }], [{ price: 101, quantity: 1 }],
  );
  assert.equal(crossed.valid, false);
  assert.equal(crossed.bids.length, 0);

  const unordered = validatePersistedFuturesDepthLevels(
    [{ price: 98, quantity: 1 }, { price: 99, quantity: 1 }],
    [{ price: 101, quantity: 1 }],
  );
  assert.equal(unordered.valid, false);

  const malformed = validatePersistedFuturesDepthLevels(
    '[{"price":"NaN","quantity":1}]', 'not-json',
  );
  assert.equal(malformed.valid, false);
  assert.deepEqual(malformed.asks, []);
});
