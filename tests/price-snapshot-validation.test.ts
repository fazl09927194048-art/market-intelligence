import test from 'node:test';
import assert from 'node:assert/strict';
import { isPriceCacheUsable, normalizeBinanceTickerRows } from '../lib/price-snapshot-validation';

const row = (overrides: Record<string, unknown> = {}) => ({
  symbol: 'BTCUSDT', lastPrice: '50000', priceChangePercent: '1.2', quoteVolume: '1000000',
  highPrice: '51000', lowPrice: '49000', bidPrice: '49999', askPrice: '50001',
  count: '1200', closeTime: '1800000000000', ...overrides,
});

test('allows only bounded non-future cached price snapshots', () => {
  assert.equal(isPriceCacheUsable(10_000, 20_000), true);
  assert.equal(isPriceCacheUsable(10_000, 20_001), false);
  assert.equal(isPriceCacheUsable(20_001, 20_000), false);
  assert.equal(isPriceCacheUsable(Number.NaN, 20_000), false);
});

test('normalizes complete valid ticker batches', () => {
  const result = normalizeBinanceTickerRows([row(), row({ symbol: 'ETHUSDT', lastPrice: '3000' })], ['BTCUSDT', 'ETHUSDT']);
  assert.equal(result?.BTCUSDT.price, 50_000);
  assert.equal(result?.ETHUSDT.price, 3_000);
});

test('rejects partial, duplicate, malformed and crossed ticker snapshots', () => {
  assert.equal(normalizeBinanceTickerRows([row()], ['BTCUSDT', 'ETHUSDT']), null);
  assert.equal(normalizeBinanceTickerRows([row(), row()], ['BTCUSDT']), null);
  assert.equal(normalizeBinanceTickerRows([row({ lastPrice: 'NaN' })], ['BTCUSDT']), null);
  assert.equal(normalizeBinanceTickerRows([row({ bidPrice: '50100', askPrice: '50000' })], ['BTCUSDT']), null);
});
