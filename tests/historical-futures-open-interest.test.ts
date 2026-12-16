import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchHistoricalFuturesOpenInterest,
  parseHistoricalOpenInterestPoint,
  validateOpenInterestWindow,
  persistHistoricalFuturesOpenInterest,
} from '../lib/historical-futures-open-interest';

test('validates USD-M open-interest period, window and latest-month boundary', () => {
  assert.equal(validateOpenInterestWindow({
    symbol: 'btcusdt', period: '15m', startTime: 1_000, endTime: 2_000, now: 3_000,
  }).symbol, 'BTCUSDT');
  assert.throws(() => validateOpenInterestWindow({
    symbol: 'BTCUSDT', period: '2m', startTime: 1_000, endTime: 2_000, now: 3_000,
  }), /Invalid open-interest window/);
  assert.throws(() => validateOpenInterestWindow({
    symbol: 'BTCUSDT', period: '15m', startTime: 0, endTime: 31 * 86_400_000, now: 32 * 86_400_000,
  }), /latest month/);
});

test('parses numeric-string fields and rejects wrong symbol, future or invalid values', () => {
  assert.deepEqual(parseHistoricalOpenInterestPoint({
    symbol: 'BTCUSDT', timestamp: '2000', sumOpenInterest: '123.4', sumOpenInterestValue: '6500000',
  }, 'BTCUSDT', '15m', 1_000, 2_500, 3_000), {
    symbol: 'BTCUSDT', period: '15m', timestamp: 2_000,
    sumOpenInterest: 123.4, sumOpenInterestValue: 6_500_000,
  });
  assert.throws(() => parseHistoricalOpenInterestPoint({
    symbol: 'ETHUSDT', timestamp: 2_000, sumOpenInterest: 1, sumOpenInterestValue: 2,
  }, 'BTCUSDT', '15m', 1_000, 2_500, 3_000), /integrity/);
  assert.throws(() => parseHistoricalOpenInterestPoint({
    symbol: 'BTCUSDT', timestamp: 4_000, sumOpenInterest: 1, sumOpenInterestValue: 2,
  }, 'BTCUSDT', '15m', 1_000, 2_500, 3_000), /integrity/);
  assert.throws(() => parseHistoricalOpenInterestPoint({
    symbol: 'BTCUSDT', timestamp: 2_000, sumOpenInterest: 0, sumOpenInterestValue: 2,
  }, 'BTCUSDT', '15m', 1_000, 2_500, 3_000), /integrity/);
});

test('open-interest persistence rejects invalid batches before database access',async()=>{
  const now=Date.now();
  const valid={symbol:'BTCUSDT',period:'5m',timestamp:now-30_000,sumOpenInterest:10,sumOpenInterestValue:100};
  await assert.rejects(()=>persistHistoricalFuturesOpenInterest({
    symbol:'BTCUSDT',period:'5m',startTime:now-120_000,endTime:now-1,
    points:[{...valid,timestamp:now}],
  }),/persistence validation/);
  await assert.rejects(()=>persistHistoricalFuturesOpenInterest({
    symbol:'BTCUSDT',period:'5m',startTime:now-120_000,endTime:now-1,
    points:[valid,{...valid,timestamp:now-60_000}],
  }),/persistence validation/);
});

test('paginates in timestamp order and exposes Binance no-trade gaps caveat', async () => {
  let calls = 0;
  const firstPage = Array.from({ length: 500 }, (_, i) => ({
    symbol: 'BTCUSDT', timestamp: 10_000 + i * 900_000,
    sumOpenInterest: '100', sumOpenInterestValue: '6000000',
  }));
  const secondPage = [{
    symbol: 'BTCUSDT', timestamp: 10_000 + 500 * 900_000,
    sumOpenInterest: '101', sumOpenInterestValue: '6100000',
  }];
  const result = await fetchHistoricalFuturesOpenInterest({
    symbol: 'BTCUSDT', period: '15m', startTime: 10_000,
    endTime: 10_000 + 600 * 900_000, now: 600_000_000,
    fetcher: async () => {
      calls++;
      return new Response(JSON.stringify(calls === 1 ? firstPage : secondPage), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.points.length, 501);
  assert.match(result.caveat, /omits periods with no trades/);
});

test('fails closed on unordered or duplicate historical observations', async () => {
  await assert.rejects(() => fetchHistoricalFuturesOpenInterest({
    symbol: 'BTCUSDT', period: '15m', startTime: 1_000,
    endTime: 10_000, now: 20_000,
    fetcher: async () => new Response(JSON.stringify([
      { symbol: 'BTCUSDT', timestamp: 2_000, sumOpenInterest: '1', sumOpenInterestValue: '2' },
      { symbol: 'BTCUSDT', timestamp: 2_000, sumOpenInterest: '1', sumOpenInterestValue: '2' },
    ]), { status: 200 }),
  }), /unordered or duplicated/);
});
