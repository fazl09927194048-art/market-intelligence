import test from 'node:test';
import assert from 'node:assert/strict';
import { hasIndependentVenueDataRights, parseCoinbaseCandles, parseKrakenCandles, parseBybitCandles, parseOkxCandles } from '../lib/independent-venue-data';
import { buildMarketEvidencePacket } from '../lib/dro-cognitive-core/market-evidence-adapter';
import type { AdvancedMarketData } from '../lib/market-advanced';

const now = Date.parse('2026-12-13T12:05:00.000Z');
const minute = 60_000;

test('parses only complete, structurally valid Coinbase USD candles', () => {
  const payload = [
    [Math.floor((now - 3 * minute) / 1000), 99, 103, 100, 102, 12],
    [Math.floor((now - minute) / 1000), 101, 105, 102, 104, 8],
    [Math.floor((now + minute) / 1000), 103, 106, 104, 105, 4],
    [Math.floor((now - 2 * minute) / 1000), 105, 100, 102, 101, 3],
  ];
  const candles = parseCoinbaseCandles(payload, 60, now);
  assert.equal(candles.length, 2);
  assert.ok(candles.every(candle => candle.closeTime <= now));
  assert.ok(candles[0].openTime < candles[1].openTime);
});

test('parses Kraken result envelope and excludes the still-forming final row', () => {
  const start = Math.floor((now - 3 * minute) / 1000);
  const payload = {
    error: [],
    result: {
      XXBTZUSD: [
        [start, '100', '103', '99', '102', '101', '12', 20],
        [start + 60, '102', '105', '101', '104', '103', '8', 18],
        [start + 120, '104', '106', '103', '105', '104', '4', 9],
        [start + 180, '105', '108', '104', '107', '106', '6', 11],
      ],
      last: 123456,
    },
  };
  const candles = parseKrakenCandles(payload, 1, now);
  assert.equal(candles.length, 3);
  assert.ok(candles.every(candle => candle.closeTime <= now));
});

test('rejects malformed or incomplete independent venue candle payloads', () => {
  assert.deepEqual(parseCoinbaseCandles({ data: [] }, 60, now), []);
  assert.deepEqual(parseKrakenCandles({ error: ['EGeneral:Invalid arguments'], result: {} }, 1, now), []);
  assert.deepEqual(parseKrakenCandles({ result: { XXBTZUSD: [[1, 2, 3, 1, 2, 2, 3, 4]] } }, 1, now), []);
});

test('adds Coinbase and Kraken as separate provider identities without relabeling USD Spot as Futures', () => {
  const base = {
    symbol: 'BTCUSDT',
    spot: { price: 100, candles: [], orderBook: { bids: [], asks: [], lastUpdateId: null }, trades: [] },
    futures: {
      price: 101, candles: [{ openTime: now - minute, open: 100, high: 102, low: 99, close: 101, volume: 5, closeTime: now - 1 }],
      orderBook: { bids: [], asks: [], lastUpdateId: null }, trades: [], fundingRate: null, fundingTime: null,
      openInterest: null, openInterestTime: null, liquidations: [],
    },
    microstructure: { spreadPct: null, orderBookImbalance: null, buyNotional: 0, sellNotional: 0, deltaNotional: 0, tradeCount: 0, liquidationBuyNotional: 0, liquidationSellNotional: 0, liquidationNetNotional: 0 },
    derivatives: { basisPct: null },
    sourceHealth: { 'Binance Futures OHLCV': 'healthy', 'Binance Futures Trades': 'down' },
    warnings: [],
    fetchedAt: new Date(now).toISOString(),
  } as AdvancedMarketData;
  const candle = { openTime: now - minute, open: 100, high: 103, low: 99, close: 102, volume: 12, closeTime: now - 1 };
  base.independentVenues = {
    coinbase: { candles: [candle], source: 'coinbase-exchange-candles', providerId: 'coinbase', observedAt: candle.closeTime, receivedAt: now, status: 'healthy' },
    kraken: { candles: [candle], source: 'kraken-spot-ohlc', providerId: 'kraken', observedAt: candle.closeTime, receivedAt: now, status: 'healthy' },
    bybit: { candles: [candle], source: 'bybit-v5-spot-kline', providerId: 'bybit', observedAt: candle.closeTime, receivedAt: now, status: 'healthy' },
    okx: { candles: [candle], source: 'okx-v5-spot-candles', providerId: 'okx', observedAt: candle.closeTime, receivedAt: now, status: 'healthy' },
  };
  const packet = buildMarketEvidencePacket({ data: base, technical: {} as any, news: [], scenarios: [], symbol: 'BTCUSDT', timeframe: '1m', nowMs: now });
  const independent = packet.records.filter(record => record.key === 'cross_venue.ohlcv' && record.status === 'VALID');
  assert.deepEqual(independent.map(record => record.providerId).sort(), ['bybit', 'coinbase', 'kraken', 'okx']);
  assert.ok(independent.filter(record => record.providerId === 'coinbase' || record.providerId === 'kraken').every(record => record.unit === 'USD_reference_spot_candle'));
  assert.ok(independent.filter(record => record.providerId === 'bybit' || record.providerId === 'okx').every(record => record.unit === 'USDT_reference_spot_candle'));
  assert.ok(independent.every(record => record.provenance.some(item => item.includes('not a Futures execution price'))));
});

test('keeps independent exchange feeds disabled without explicit data-use permissions', () => {
  assert.equal(hasIndependentVenueDataRights('coinbase', {}), false);
  assert.equal(hasIndependentVenueDataRights('kraken', {}), false);
  assert.equal(hasIndependentVenueDataRights('coinbase', { DRO_COINBASE_AI_AND_EXTERNAL_DISPLAY_LICENSE_REFERENCE: '   ' }), false);
  assert.equal(hasIndependentVenueDataRights('kraken', { DRO_KRAKEN_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE: 'approval-123' }), false);
  assert.equal(hasIndependentVenueDataRights('coinbase', { DRO_COINBASE_AI_AND_EXTERNAL_DISPLAY_LICENSE_REFERENCE: 'approval-456' }), false);
  assert.equal(hasIndependentVenueDataRights('bybit', { DRO_BYBIT_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE: 'https://licenses.example/bybit' }), true);
  assert.equal(hasIndependentVenueDataRights('okx', { DRO_OKX_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE: 'https://licenses.example/okx' }), true);
});

test('parses only closed Bybit V5 spot candles and rejects exchange errors', () => {
  const start = now - 3 * minute;
  const payload = { retCode: 0, result: { list: [
    [String(start + 2 * minute), '102', '104', '101', '103', '9', '927'],
    [String(start + minute), '101', '103', '100', '102', '8', '816'],
    [String(start), '100', '102', '99', '101', '7', '707'],
  ] } };
  const candles = parseBybitCandles(payload, minute, now);
  assert.equal(candles.length, 3);
  assert.ok(candles.every(c => c.closeTime <= now));
  assert.deepEqual(parseBybitCandles({ retCode: 10001, result: { list: [] } }, minute, now), []);
});

test('parses only confirmed OKX V5 spot candles', () => {
  const start = now - 3 * minute;
  const payload = { code: '0', data: [
    [String(start + 2 * minute), '102', '104', '101', '103', '9', '9', '927', '1'],
    [String(start + minute), '101', '103', '100', '102', '8', '8', '816', '0'],
    [String(start), '100', '102', '99', '101', '7', '7', '707', '1'],
  ] };
  const candles = parseOkxCandles(payload, minute, now);
  assert.equal(candles.length, 2);
  assert.ok(candles.every(c => c.closeTime <= now));
  assert.deepEqual(parseOkxCandles({ code: '50000', data: [] }, minute, now), []);
});
