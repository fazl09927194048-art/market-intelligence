import test from 'node:test';
import assert from 'node:assert/strict';
import { assessFuturesCandleFreshness } from '../lib/futures-candle-freshness';

test('accepts a current in-progress Futures candle', () => {
  const now = 1_800_000;
  const result = assessFuturesCandleFreshness([{ openTime: now - 45_000, closeTime: now + 14_999 }], '1m', now);
  assert.equal(result.fresh, true);
  assert.equal(result.reason, null);
});

test('rejects a successful but stale Futures candle series', () => {
  const now = 1_800_000;
  const result = assessFuturesCandleFreshness([{ openTime: now - 120_000, closeTime: now - 60_001 }], '1m', now);
  assert.equal(result.fresh, false);
  assert.match(result.reason || '', /older than one interval/);
});

test('rejects missing, malformed and future candle timestamps', () => {
  const now = 1_800_000;
  assert.equal(assessFuturesCandleFreshness([], '1m', now).fresh, false);
  assert.equal(assessFuturesCandleFreshness([{ openTime: 0, closeTime: 0 }], '1m', now).fresh, false);
  assert.equal(assessFuturesCandleFreshness([{ openTime: now + 60_000, closeTime: now + 120_000 }], '1m', now).fresh, false);
});

test('uses the selected interval rather than a fixed freshness window', () => {
  const now = 50_000_000;
  assert.equal(assessFuturesCandleFreshness([{ openTime: now - 3_600_000, closeTime: now + 1 }], '1h', now).fresh, true);
  assert.equal(assessFuturesCandleFreshness([{ openTime: now - 3_600_000, closeTime: now + 1 }], '15m', now).fresh, false);
});

test('uses the actual UTC calendar-month duration for monthly Futures candles', () => {
  const openTime = Date.UTC(2026, 0, 1, 0, 0, 0);
  const now = Date.UTC(2026, 1, 1, 0, 0, 20);
  const result = assessFuturesCandleFreshness([{ openTime, closeTime: Date.UTC(2026, 1, 1) - 1 }], '1M', now);
  assert.equal(result.fresh, true);
  assert.equal(result.maxAgeMs, 31 * 24 * 60 * 60 * 1000 + 30_000);
});

test('rejects stale monthly candles using the calendar-month window', () => {
  const openTime = Date.UTC(2026, 0, 1, 0, 0, 0);
  const now = Date.UTC(2026, 1, 2, 0, 0, 0);
  const result = assessFuturesCandleFreshness([{ openTime, closeTime: Date.UTC(2026, 1, 1) - 1 }], '1M', now);
  assert.equal(result.fresh, false);
});
