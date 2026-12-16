import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMarketQuery } from '../lib/market-request-validation';

test('normalizes valid Futures signal query values and applies safe defaults', () => {
  assert.deepEqual(normalizeMarketQuery({}), {
    ok: true,
    value: { symbol: 'BTCUSDT', interval: '15m', limit: 200 },
  });
  assert.deepEqual(normalizeMarketQuery({ symbol: ' ethusdt ', interval: '1h', limit: '500' }), {
    ok: true,
    value: { symbol: 'ETHUSDT', interval: '1h', limit: 500 },
  });
});

test('rejects malformed symbols and unsupported intervals', () => {
  assert.equal(normalizeMarketQuery({ symbol: 'BTC/USDT' }).ok, false);
  assert.equal(normalizeMarketQuery({ symbol: 'BTCUSDT', interval: '2m' }).ok, false);
});

test('rejects non-integer, undersized and oversized candle limits', () => {
  for (const limit of ['abc', '1.5', '-1', '49', '501', '']) {
    assert.equal(normalizeMarketQuery({ limit }).ok, false, limit);
  }
  assert.equal(normalizeMarketQuery({ limit: '50' }).ok, true);
});
