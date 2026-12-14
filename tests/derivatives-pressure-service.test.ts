import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveSynchronizedCandleFlow } from '../lib/dro-cognitive-core/derivatives-pressure-service';
import { hasCompleteOpenInterestCoverage } from '../lib/historical-futures-open-interest';

const now = 1_800_000_000_000;
const interval = 5 * 60_000;
function candles() {
  const firstOpen = now - interval * 3 - 1_000;
  return [0, 1, 2].map((step) => ({
    openTime: firstOpen + step * interval,
    closeTime: firstOpen + step * interval + interval - 1,
    open: 100 + step,
    high: 104 + step,
    low: 99 + step,
    close: 102 + step,
    volume: 10,
    quoteVolume: 1_000,
    trades: 100,
    takerBuyBaseVolume: 6,
    takerBuyQuoteVolume: 600,
  }));
}

test('synchronized candle flow derives price and taker ratio from the same closed bars', () => {
  const result = deriveSynchronizedCandleFlow(candles(), now);
  assert.ok(result);
  assert.equal(result.candlesUsed, 3);
  assert.equal(result.takerBuySellRatio, 1.5);
  assert.ok(result.priceChangePct > 0);
});

test('synchronized candle flow rejects stale, forming, gapped and invalid bars', () => {
  const stale = candles().map(x => ({ ...x, closeTime: x.closeTime - interval * 3 }));
  assert.equal(deriveSynchronizedCandleFlow(stale, now), null);
  const gap = candles();
  gap[2] = { ...gap[2], openTime: gap[2].openTime + 1 };
  assert.equal(deriveSynchronizedCandleFlow(gap, now), null);
  const forming = candles();
  forming[2] = { ...forming[2], closeTime: now };
  assert.equal(deriveSynchronizedCandleFlow(forming, now), null);
  const invalid = candles();
  invalid[1] = { ...invalid[1], takerBuyQuoteVolume: 1_001 };
  assert.equal(deriveSynchronizedCandleFlow(invalid, now), null);
});

test('synchronized candle flow rejects bars whose close boundary does not match a 5m interval', () => {
  const malformed = candles();
  malformed[1] = { ...malformed[1], closeTime: malformed[1].closeTime - 1 };
  assert.equal(deriveSynchronizedCandleFlow(malformed, now), null);
});

test('synchronized candle flow rejects invalid OHLCV invariants and unaligned UTC opens', () => {
  const invalidHigh = candles();
  invalidHigh[1] = { ...invalidHigh[1], high: 100 };
  assert.equal(deriveSynchronizedCandleFlow(invalidHigh, now), null);
  const invalidLow = candles();
  invalidLow[1] = { ...invalidLow[1], low: 104 };
  assert.equal(deriveSynchronizedCandleFlow(invalidLow, now), null);
  const invalidBaseFlow = candles();
  invalidBaseFlow[1] = { ...invalidBaseFlow[1], takerBuyBaseVolume: 11 };
  assert.equal(deriveSynchronizedCandleFlow(invalidBaseFlow, now), null);
  const unaligned = candles();
  unaligned[0] = { ...unaligned[0], openTime: unaligned[0].openTime + 1, closeTime: unaligned[0].closeTime + 1 };
  assert.equal(deriveSynchronizedCandleFlow(unaligned, now), null);
});

test('synchronized candle flow rejects zero sell flow and insufficient samples', () => {
  const allBuy = candles().map(x => ({ ...x, takerBuyQuoteVolume: x.quoteVolume }));
  assert.equal(deriveSynchronizedCandleFlow(allBuy, now), null);
  assert.equal(deriveSynchronizedCandleFlow(candles().slice(0, 2), now), null);
});

test('open-interest archive coverage requires an unbroken receipt interval', () => {
  assert.equal(hasCompleteOpenInterestCoverage([
    { startTime: now - 20 * 60_000, endTime: now - 10 * 60_000, period: '5m' },
    { startTime: now - 10 * 60_000, endTime: now - 1, period: '5m' },
  ], now - 20 * 60_000, now - 1), true);
  assert.equal(hasCompleteOpenInterestCoverage([
    { startTime: now - 20 * 60_000, endTime: now - 11 * 60_000, period: '5m' },
    { startTime: now - 10 * 60_000, endTime: now - 1, period: '5m' },
  ], now - 20 * 60_000, now - 1), false);
  assert.equal(hasCompleteOpenInterestCoverage([
    { startTime: now - 20 * 60_000, endTime: now - 1, period: '15m' },
  ], now - 20 * 60_000, now - 1), false);
});
