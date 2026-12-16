import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast, buildSignal } from '../lib/signal';
import type { AdvancedMarketData } from '../lib/market-advanced';

const now = Date.now();
function fixture(): AdvancedMarketData {
  const candle = { openTime: now - 60_000, open: 100, high: 102, low: 99, close: 101, volume: 10, closeTime: now - 1 };
  return {
    symbol: 'BTCUSDT',
    spot: { price: 101, candles: [], orderBook: { bids: [], asks: [], lastUpdateId: null }, trades: [] },
    futures: { price: 101, candles: Array.from({ length: 20 }, (_, i) => ({ ...candle, openTime: candle.openTime - (19 - i) * 60_000, closeTime: candle.closeTime - (19 - i) * 60_000 })), orderBook: { bids: [], asks: [], lastUpdateId: null }, trades: [], fundingRate: 0, fundingTime: now, openInterest: 100, openInterestTime: now, liquidations: [] },
    microstructure: { spreadPct: null, orderBookImbalance: null, buyNotional: 0, sellNotional: 0, deltaNotional: 0, tradeCount: 0, liquidationBuyNotional: 0, liquidationSellNotional: 0, liquidationNetNotional: 0 },
    derivatives: { basisPct: null },
    sourceHealth: { 'Binance Futures Price': 'healthy', 'Binance Futures OHLCV': 'degraded' },
    warnings: [], fetchedAt: new Date(now).toISOString(),
  } as AdvancedMarketData;
}
const technical = {
  confidence: 90, warnings: [], indicators: { atr14: 2, rsi14: 55, ema20: 101, ema50: 100, macd: 1, macdSignal: 0 },
  liquidity: { imbalance: 0 }, structure: { trend: 'UP' }, volatility: { regime: 'NORMAL' },
} as any;

test('blocks directional signals when the Futures OHLCV feed is degraded', () => {
  const result = buildSignal(fixture(), technical);
  assert.equal(result.signal, 'NO TRADE');
  assert.equal(result.dataFresh, true);
  assert.ok(result.conflicts.some(x => /Futures price or OHLCV source is not healthy/.test(x)));
});

test('blocks forecasts when the Futures OHLCV feed is degraded', () => {
  const result = buildForecast(fixture(), technical);
  assert.equal(result.bias, 'UNAVAILABLE');
});
