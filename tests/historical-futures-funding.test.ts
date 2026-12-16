import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTradeFundingReturnPct,
  hasCompleteFundingCoverage,
  parseHistoricalFundingEvent,
  validateFundingWindow,
  persistHistoricalFuturesFunding,
} from '../lib/historical-futures-funding';

const base = {
  entryPrice: 100,
  entryTime: 1_000,
  exitTime: 3_000,
};

test('positive funding is paid by longs and received by shorts using mark notional', () => {
  const events = [{ symbol: 'BTCUSDT', fundingTime: 2_000, fundingRate: 0.001, markPrice: 100 }];
  assert.equal(calculateTradeFundingReturnPct({ ...base, side: 'LONG', events }), -0.1);
  assert.equal(calculateTradeFundingReturnPct({ ...base, side: 'SHORT', events }), 0.1);
});

test('negative funding reverses long and short cash flows', () => {
  const events = [{ symbol: 'BTCUSDT', fundingTime: 2_000, fundingRate: -0.002, markPrice: 105 }];
  assert.equal(calculateTradeFundingReturnPct({ ...base, side: 'LONG', events }), 0.21);
  assert.equal(calculateTradeFundingReturnPct({ ...base, side: 'SHORT', events }), -0.21);
});

test('funding timestamps use the documented open-entry, closed-exit interval', () => {
  const events = [
    { symbol: 'BTCUSDT', fundingTime: 1_000, fundingRate: 0.01, markPrice: 100 },
    { symbol: 'BTCUSDT', fundingTime: 3_000, fundingRate: 0.001, markPrice: 100 },
    { symbol: 'BTCUSDT', fundingTime: 3_001, fundingRate: 0.01, markPrice: 100 },
  ];
  assert.equal(calculateTradeFundingReturnPct({ ...base, side: 'LONG', events }), -0.1);
});

test('funding coverage accepts adjacent archived windows but rejects a gap', () => {
  assert.equal(hasCompleteFundingCoverage([
    { startTime: 0, endTime: 1_500 },
    { startTime: 1_500, endTime: 4_000 },
  ], 1_000, 3_000), true);
  assert.equal(hasCompleteFundingCoverage([
    { startTime: 0, endTime: 1_499 },
    { startTime: 1_501, endTime: 4_000 },
  ], 1_000, 3_000), false);
  assert.equal(hasCompleteFundingCoverage([], 1_000, 1_000), true);
});

test('funding persistence refuses future archive windows before writing coverage',async()=>{
  await assert.rejects(()=>persistHistoricalFuturesFunding({
    symbol:'BTCUSDT',startTime:1_000,endTime:Date.now()+60_000,events:[],
  }),/Invalid historical Futures funding window/);
});

test('funding source rows and request windows reject malformed or future data', () => {
  assert.deepEqual(parseHistoricalFundingEvent({
    symbol: 'BTCUSDT', fundingTime: 2_000, fundingRate: '0.0005', markPrice: '65000',
  }, 'BTCUSDT', 3_000), {
    symbol: 'BTCUSDT', fundingTime: 2_000, fundingRate: 0.0005, markPrice: 65_000,
  });
  assert.throws(() => parseHistoricalFundingEvent({
    symbol: 'ETHUSDT', fundingTime: 2_000, fundingRate: 0, markPrice: 100,
  }, 'BTCUSDT', 3_000), /validation/);
  assert.throws(() => parseHistoricalFundingEvent({
    symbol: 'BTCUSDT', fundingTime: 4_000, fundingRate: 0, markPrice: 100,
  }, 'BTCUSDT', 3_000), /validation/);
  assert.throws(() => validateFundingWindow({
    symbol: 'BTCUSDT', startTime: 2_000, endTime: 1_000, now: 3_000,
  }), /Invalid/);
});
