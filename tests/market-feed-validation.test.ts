import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFuturesKlineRows, validateToobitKlineRows, validateBybitKlineRows, validateOkxKlineRows, marketKlineWindowStart, validateOrderBookLevels, hasContiguousFuturesCandles } from '../lib/market-feed-validation';

const kline = (overrides: Record<number, unknown> = {}) => {
  const row: unknown[] = [60_000, '100', '110', '95', '105', '12', 119_999, '1260', 42, '5', '525', '0'];
  for (const [index, value] of Object.entries(overrides)) row[Number(index)] = value;
  return row;
};

test('validates Binance USD-M Futures kline rows and preserves taker volume mapping', () => {
  const result = validateFuturesKlineRows([kline()], '1m', 130_000);
  assert.equal(result.candles.length, 1);
  assert.equal(result.rejected, 0);
  assert.equal(result.candles[0].takerBuyBaseVolume, 5);
  assert.equal(result.candles[0].takerBuyQuoteVolume, 525);
});

test('rejects malformed, future, impossible OHLC and impossible taker-volume candles', () => {
  const result = validateFuturesKlineRows([
    kline({ 1: 'NaN' }),
    kline({ 0: 200_000 }),
    kline({ 2: '90' }),
    kline({ 9: '13' }),
    ['short'],
  ], '1m', 130_000);
  assert.equal(result.candles.length, 0);
  assert.equal(result.rejected, 5);
});

test('sorts candles and rejects duplicate open timestamps', () => {
  const result = validateFuturesKlineRows([kline({ 0: 120_000, 6: 179_999 }), kline()], '1m', 200_000);
  assert.deepEqual(result.candles.map(c => c.time), [60_000, 120_000]);
  assert.equal(result.rejected, 0);
  const duplicate = validateFuturesKlineRows([kline(), kline()], '1m', 130_000);
  assert.equal(duplicate.candles.length, 1);
  assert.equal(duplicate.rejected, 1);
});

const toobitKline = (overrides: Record<number, unknown> = {}) => {
  const row: unknown[] = [60_000, '100', '110', '95', '105', '12', 0, '1260', 42, '5', '525'];
  for (const [index, value] of Object.entries(overrides)) row[Number(index)] = value;
  return row;
};

test('validates Toobit OHLC rows while ignoring its deprecated index 6 field', () => {
  const result = validateToobitKlineRows([toobitKline()], '1m', 130_000);
  assert.equal(result.candles.length, 1);
  assert.equal(result.rejected, 0);
  assert.equal(result.candles[0].quoteVolume, 1260);
  assert.equal(result.candles[0].trades, 42);
});

test('rejects malformed, future and impossible Toobit candles', () => {
  const result = validateToobitKlineRows([
    toobitKline({ 1: 'NaN' }),
    toobitKline({ 0: 200_000 }),
    toobitKline({ 2: '90' }),
    toobitKline({ 9: '13' }),
    ['short'],
  ], '1m', 130_000);
  assert.equal(result.candles.length, 0);
  assert.equal(result.rejected, 5);
});

test('sorts Toobit candles and rejects duplicate open timestamps', () => {
  const result = validateToobitKlineRows([toobitKline({ 0: 120_000 }), toobitKline()], '1m', 200_000);
  assert.deepEqual(result.candles.map(c => c.time), [60_000, 120_000]);
  const duplicate = validateToobitKlineRows([toobitKline(), toobitKline()], '1m', 130_000);
  assert.equal(duplicate.candles.length, 1);
  assert.equal(duplicate.rejected, 1);
});

test('normalizes valid order book levels and rejects crossed or empty books', () => {
  const valid = validateOrderBookLevels(
    [['100', '2'], ['101', '1'], ['NaN', '4'], ['99', '-1']],
    [['102', '3'], ['103', '1']],
  );
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.bids.map(level => level.price), [101, 100]);
  assert.equal(valid.bids[0].value, 101);
  assert.equal(validateOrderBookLevels([['103', '1']], [['102', '1']]).valid, false);
  assert.equal(validateOrderBookLevels([], [['102', '1']]).valid, false);
});

test('accepts a valid 31-day monthly Futures candle using calendar boundaries', () => {
  const openTime = Date.UTC(2026, 0, 1);
  const closeTime = Date.UTC(2026, 1, 1) - 1;
  const result = validateFuturesKlineRows([
    kline({ 0: openTime, 6: closeTime }),
  ], '1M', Date.UTC(2026, 1, 1, 0, 1));
  assert.equal(result.candles.length, 1);
  assert.equal(result.rejected, 0);
});

test('requires a contiguous Futures candle sequence and handles calendar months', () => {
  assert.equal(hasContiguousFuturesCandles([{ time: 60_000 }, { time: 120_000 }, { time: 180_000 }], '1m'), true);
  assert.equal(hasContiguousFuturesCandles([{ time: 60_000 }, { time: 180_000 }], '1m'), false);
  assert.equal(hasContiguousFuturesCandles([{ time: Date.UTC(2026, 0, 1) }, { time: Date.UTC(2026, 1, 1) }], '1M'), true);
  assert.equal(hasContiguousFuturesCandles([{ time: Date.UTC(2026, 0, 1) }, { time: Date.UTC(2026, 1, 2) }], '1M'), false);
});

const bybitKline=(time=60_000,overrides:Record<number,unknown>={})=>{const row:unknown[]=[time,'100','110','95','105','12','1260'];for(const [i,v] of Object.entries(overrides))row[Number(i)]=v;return row};
test('validates Bybit V5 candles and sorts reverse-chronological exchange rows',()=>{const result=validateBybitKlineRows([bybitKline(120_000),bybitKline()], '1m',200_000);assert.deepEqual(result.candles.map(x=>x.time),[60_000,120_000]);assert.equal(result.rejected,0)});
test('rejects invalid Bybit OHLC, future timestamps and duplicate candle times',()=>{const result=validateBybitKlineRows([bybitKline(60_000,{2:'90'}),bybitKline(250_000),bybitKline(),bybitKline()], '1m',200_000);assert.equal(result.candles.length,1);assert.equal(result.rejected,3)});

test('calculates Bybit monthly history windows using calendar month boundaries', () => {
  const end = Date.UTC(2026, 2, 15, 12);
  assert.equal(marketKlineWindowStart('1M', 2, end), Date.UTC(2026, 0, 1));
  assert.equal(marketKlineWindowStart('1M', 1, Date.UTC(2026, 0, 31)), Date.UTC(2025, 11, 1));
  assert.equal(marketKlineWindowStart('15m', 4, end), end - 60 * 60_000);
  assert.equal(marketKlineWindowStart('unknown', 4, end), null);
  assert.equal(marketKlineWindowStart('1M', 0, end), null);
});


const okxKline=(time=60_000,overrides:Record<number,unknown>={})=>{const row:unknown[]=[String(time),'100','110','95','105','12','0.12','12.6','1'];for(const [i,v] of Object.entries(overrides))row[Number(i)]=v;return row};
test('validates OKX Spot candles using base volume and completed or active candle flags',()=>{
 const result=validateOkxKlineRows([okxKline(),okxKline(120_000,{8:'0'})],'15m','SPOT',200_000);
 assert.equal(result.candles.length,2);assert.equal(result.candles[0].volume,12);assert.equal(result.rejected,0);
});
test('validates OKX linear swap volume in base currency and rejects malformed rows',()=>{
 const result=validateOkxKlineRows([okxKline(),okxKline(120_000,{2:'90'}),okxKline(250_000),okxKline(180_000,{8:'2'})],'15m','FUTURES',200_000);
 assert.equal(result.candles.length,1);assert.equal(result.candles[0].volume,0.12);assert.equal(result.rejected,3);
});
