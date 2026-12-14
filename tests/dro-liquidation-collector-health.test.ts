import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLiquidationCollectorHeartbeat } from '../lib/dro-liquidation-collector-health';

const now = 1_800_000_000_000;
const heartbeat = {
  collectorId: 'render-worker-a',
  at: now - 1_000,
  connected: true,
  queueDepth: 12,
  received: 900,
  rejected: 2,
  symbols: [
    { symbol: 'BTCUSDT', received: 500, lastEventAt: now - 2_000 },
    { symbol: 'ETHUSDT', received: 400, lastEventAt: null },
  ],
};

test('collector heartbeat parser normalizes symbols and preserves per-symbol counters', () => {
  const parsed = parseLiquidationCollectorHeartbeat(heartbeat, now);
  assert.equal(parsed.collectorId, 'render-worker-a');
  assert.equal(parsed.symbols[0].symbol, 'BTCUSDT');
  assert.equal(parsed.symbols[1].lastEventAt, null);
  assert.equal(parsed.received, 900);
});

test('collector heartbeat rejects stale, future and malformed counters', () => {
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, at: now - 6 * 60_000 }, now), /validation/);
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, at: now + 60_000 }, now), /validation/);
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, queueDepth: 20_001 }, now), /validation/);
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, received: -1 }, now), /validation/);
});

test('collector heartbeat rejects duplicate symbols and event timestamps after heartbeat', () => {
  assert.throws(() => parseLiquidationCollectorHeartbeat({
    ...heartbeat, symbols: [heartbeat.symbols[0], { ...heartbeat.symbols[0], symbol: 'btcusdt' }],
  }, now), /validation/);
  assert.throws(() => parseLiquidationCollectorHeartbeat({
    ...heartbeat, symbols: [{ symbol: 'BTCUSDT', received: 1, lastEventAt: now + 10_000 }],
  }, now), /validation/);
});

test('collector heartbeat rejects untrusted collector identities and excessive symbol lists', () => {
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, collectorId: '../worker' }, now), /validation/);
  assert.throws(() => parseLiquidationCollectorHeartbeat({ ...heartbeat, symbols: [] }, now), /validation/);
});
