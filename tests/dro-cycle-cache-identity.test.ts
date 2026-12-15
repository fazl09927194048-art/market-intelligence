import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChartContextCacheKey } from '../lib/dro-cycle-cache-identity';

const base = {
  source: 'browser',
  symbol: 'BTCUSDT',
  interval: '15m',
  pagePrice: 87500,
  extraction: 'dom',
  quality: 'verified',
  ageMs: 12_000,
};

test('equivalent fresh chart contexts share a cycle-cache identity despite timestamp age jitter', () => {
  assert.equal(
    buildChartContextCacheKey(base),
    buildChartContextCacheKey({ ...base, ageMs: 18_000 }),
  );
});

test('different observed chart prices never share a cycle-cache identity', () => {
  assert.notEqual(
    buildChartContextCacheKey(base),
    buildChartContextCacheKey({ ...base, pagePrice: 87525 }),
  );
});

test('partial and verified chart contexts never share a cycle-cache identity', () => {
  assert.notEqual(
    buildChartContextCacheKey(base),
    buildChartContextCacheKey({ ...base, quality: 'partial' }),
  );
});

test('fresh and stale chart contexts never share a cycle-cache identity', () => {
  assert.notEqual(
    buildChartContextCacheKey(base),
    buildChartContextCacheKey({ ...base, ageMs: 120_001 }),
  );
});
