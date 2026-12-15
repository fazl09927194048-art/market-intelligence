import test from 'node:test';
import assert from 'node:assert/strict';
import { BinanceFuturesDepthSynchronizer, parseBinanceFuturesDepthEvent } from '../lib/binance-futures-depth-sync';

const snapshot = () => ({
  lastUpdateId: 100,
  bids: [{ price: 99, quantity: 2 }, { price: 98, quantity: 3 }],
  asks: [{ price: 101, quantity: 4 }, { price: 102, quantity: 5 }],
});
const event = (overrides: Record<string, unknown> = {}) => ({
  U: 99, u: 101, pu: 98, E: 1_797_120_000_000,
  b: [['99', '7']], a: [['101', '4']],
  ...overrides,
});

test('parses USD-M diff events and accepts zero quantity as a deletion', () => {
  const parsed = parseBinanceFuturesDepthEvent(event({ b: [['99', '0']] }));
  assert.deepEqual(parsed.bids, [{ price: 99, quantity: 0 }]);
  assert.equal(parsed.eventTime, 1_797_120_000_000);
});

test('rejects malformed sequence IDs and invalid diff levels', () => {
  assert.throws(() => parseBinanceFuturesDepthEvent(event({ U: 102, u: 101 })));
  assert.throws(() => parseBinanceFuturesDepthEvent(event({ pu: -1 })));
  assert.throws(() => parseBinanceFuturesDepthEvent(event({ b: [['0', '1']] })));
  assert.throws(() => parseBinanceFuturesDepthEvent(event({ a: [['101', '-1']] })));
  assert.throws(() => parseBinanceFuturesDepthEvent(event({ b: [['99', '']] })));
});

test('buffers stream events until snapshot and requires the bootstrap event to bridge it', () => {
  const sync = new BinanceFuturesDepthSynchronizer();
  assert.equal(sync.push(event()).status, 'buffering');
  const view = sync.applySnapshot(snapshot());
  assert.equal(view.status, 'synchronized');
  assert.equal(view.lastUpdateId, 101);
  assert.equal(view.bids[0].quantity, 7);
});

test('applies contiguous updates and removes levels when quantity is zero', () => {
  const sync = new BinanceFuturesDepthSynchronizer();
  sync.applySnapshot(snapshot());
  sync.push(event());
  const view = sync.push(event({
    U: 102, u: 103, pu: 101,
    b: [['99', '0'], ['97', '8']],
    a: [],
  }));
  assert.equal(view.status, 'synchronized');
  assert.deepEqual(view.bids, [{ price: 98, quantity: 3 }, { price: 97, quantity: 8 }]);
});

test('invalidates the book on a pu sequence gap and exposes no stale levels', () => {
  const sync = new BinanceFuturesDepthSynchronizer();
  sync.applySnapshot(snapshot());
  sync.push(event());
  const view = sync.push(event({ U: 103, u: 104, pu: 102 }));
  assert.equal(view.status, 'recovery_required');
  assert.equal(view.lastUpdateId, null);
  assert.deepEqual(view.bids, []);
  assert.match(view.reason ?? '', /sequence gap/i);
});

test('requires a new snapshot when no event bridges the snapshot update ID', () => {
  const sync = new BinanceFuturesDepthSynchronizer();
  sync.push(event({ U: 102, u: 103, pu: 101 }));
  const view = sync.applySnapshot(snapshot());
  assert.equal(view.status, 'recovery_required');
  assert.deepEqual(view.asks, []);
});

test('rejects crossed snapshots and crossed incremental updates', () => {
  const crossed = new BinanceFuturesDepthSynchronizer();
  assert.equal(crossed.applySnapshot({
    lastUpdateId: 1,
    bids: [{ price: 101, quantity: 1 }],
    asks: [{ price: 101, quantity: 1 }],
  }).status, 'recovery_required');

  const sync = new BinanceFuturesDepthSynchronizer();
  sync.applySnapshot(snapshot());
  sync.push(event());
  const view = sync.push(event({ U: 102, u: 103, pu: 101, a: [['99', '2']] }));
  assert.equal(view.status, 'recovery_required');
});

test('bounds the pre-snapshot event buffer', () => {
  const sync = new BinanceFuturesDepthSynchronizer({ maxBufferedEvents: 1 });
  sync.push(event());
  const view = sync.push(event({ U: 102, u: 103, pu: 101 }));
  assert.equal(view.status, 'recovery_required');
  assert.match(view.reason ?? '', /buffer limit/i);
});

test('requires both sides and positive levels in a snapshot', () => {
  const sync = new BinanceFuturesDepthSynchronizer();
  const view = sync.applySnapshot({
    lastUpdateId: 1,
    bids: [{ price: 99, quantity: 0 }],
    asks: [{ price: 101, quantity: 1 }],
  });
  assert.equal(view.status, 'recovery_required');
});

test('fails closed when the synchronized depth stream exceeds its freshness budget',()=>{
 const sync=new BinanceFuturesDepthSynchronizer();
 sync.applySnapshot(snapshot(),10_000);
 sync.push(event(),10_100);
 assert.equal(sync.checkFreshness(14_000,5_000).status,'synchronized');
 const stale=sync.checkFreshness(15_101,5_000);
 assert.equal(stale.status,'recovery_required');
 assert.deepEqual(stale.bids,[]);
 assert.equal(stale.lastReceivedAtMs,null);
 assert.match(stale.reason??'',/stale/i);
});

test('rejects future local receipt timestamps during freshness checks',()=>{
 const sync=new BinanceFuturesDepthSynchronizer();
 sync.applySnapshot(snapshot(),20_000);
 sync.push(event(),20_100);
 const view=sync.checkFreshness(20_000,5_000);
 assert.equal(view.status,'recovery_required');
 assert.match(view.reason??'',/future/i);
});
