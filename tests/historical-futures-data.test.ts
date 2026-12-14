import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchHistoricalFuturesCandles,
  futuresIntervalMs,
  parseHistoricalFuturesKline,
  validateHistoricalFuturesWindow,
  validateHistoricalFuturesCandleBatch,
} from '../lib/historical-futures-data';

const row=(openTime:number,closeTime:number,open=100,close=101)=>[
  openTime,String(open),String(Math.max(open,close)+1),String(Math.min(open,close)-1),String(close),
  '10',closeTime,'200','10','4','80'
];

test('Futures kline parser validates OHLCV and preserves trade-flow fields',()=>{
  const parsed=parseHistoricalFuturesKline(row(0,59_999),100_000);
  assert.ok(parsed);
  assert.equal(parsed!.openTime,0);
  assert.equal(parsed!.trades,10);
  assert.equal(parsed!.takerBuyBaseVolume,4);
  assert.equal(parseHistoricalFuturesKline(row(0,100_000),100_000),null);
  assert.throws(()=>parseHistoricalFuturesKline([0,100,99,101,100,1,59_999,2,1,1,1],100_000),/invariants/);
  const missing: unknown[]=row(0,59_999); missing[5]=null;
  assert.throws(()=>parseHistoricalFuturesKline(missing,100_000),/Non-numeric/);
});

test('historical window requires valid UTC candle boundaries and bounded range',()=>{
  assert.equal(futuresIntervalMs('15m'),900_000);
  assert.equal(futuresIntervalMs('1M'),2_592_000_000);
  assert.deepEqual(
    validateHistoricalFuturesWindow({symbol:'btcusdt',interval:'1m',startTime:0,endTime:119_999,now:200_000}),
    {symbol:'BTCUSDT',interval:'1m',duration:60_000,now:200_000},
  );
  assert.throws(()=>validateHistoricalFuturesWindow({symbol:'BTCUSDT',interval:'1m',startTime:1,endTime:119_999,now:200_000}),/align/);
  assert.throws(()=>validateHistoricalFuturesWindow({symbol:'BTCUSDT',interval:'unsupported',startTime:0,endTime:1000,now:200_000}),/Unsupported/);
  assert.doesNotThrow(()=>validateHistoricalFuturesWindow({symbol:'BTCUSDT',interval:'1w',startTime:345_600_000,endTime:604_800_000,now:1_000_000_000}));
  assert.throws(()=>validateHistoricalFuturesWindow({symbol:'BTCUSDT',interval:'1w',startTime:0,endTime:604_800_000,now:1_000_000_000}),/Monday/);
});

test('persistence batch validator rejects malformed, overlapping and unclosed candles',()=>{
  const valid = { openTime:0, closeTime:59_999, open:100, high:102, low:99, close:101,
    volume:10, quoteVolume:200, trades:10, takerBuyBaseVolume:4, takerBuyQuoteVolume:80 };
  assert.equal(validateHistoricalFuturesCandleBatch({symbol:'btcusdt',interval:'1m',candles:[valid],now:100_000}).symbol,'BTCUSDT');
  assert.throws(()=>validateHistoricalFuturesCandleBatch({symbol:'BTCUSDT',interval:'1m',candles:[{...valid,high:100}],now:100_000}),/integrity/);
  assert.throws(()=>validateHistoricalFuturesCandleBatch({symbol:'BTCUSDT',interval:'1m',candles:[{...valid,closeTime:59_998}],now:100_000}),/boundary/);
  assert.throws(()=>validateHistoricalFuturesCandleBatch({symbol:'BTCUSDT',interval:'1m',candles:[valid,{...valid,openTime:30_000,closeTime:89_999}],now:100_000}),/integrity/);
  assert.throws(()=>validateHistoricalFuturesCandleBatch({symbol:'BTCUSDT',interval:'1m',candles:[{...valid,closeTime:100_000}],now:200_000}),/integrity/);
});

test('history fetcher returns only closed, ordered and contiguous Futures candles',async()=>{
  const calls:string[]=[];
  const fetcher:typeof fetch=async(input)=> {
    calls.push(String(input));
    return new Response(JSON.stringify([row(0,59_999),row(60_000,119_999,101,102)]),{status:200,headers:{'Content-Type':'application/json'}});
  };
  const result=await fetchHistoricalFuturesCandles({
    symbol:'BTCUSDT',interval:'1m',startTime:0,endTime:119_999,now:200_000,fetcher,
  });
  assert.equal(result.candles.length,2);
  assert.equal(result.sourceId,'binance-usdm-futures');
  assert.equal(result.sourceVersion,'binance-fapi-klines-v1');
  assert.equal(calls.length,1);
});

test('history fetcher rejects gaps rather than storing partial or fabricated series',async()=>{
  const fetcher:typeof fetch=async()=>new Response(JSON.stringify([row(0,59_999),row(120_000,179_999)]),{status:200});
  await assert.rejects(()=>fetchHistoricalFuturesCandles({
    symbol:'BTCUSDT',interval:'1m',startTime:0,endTime:179_999,now:200_000,fetcher,
  }),/gap or overlap/);
});


test('history fetcher paginates at the exchange page boundary without duplicate candles',async()=>{
  const first=Array.from({length:1000},(_,index)=>row(index*60_000,(index+1)*60_000-1));
  let calls=0;
  const fetcher:typeof fetch=async(input)=>{
    calls++;
    const url=new URL(String(input));
    if(calls===1){assert.equal(url.searchParams.get('startTime'),'0');return new Response(JSON.stringify(first),{status:200});}
    assert.equal(url.searchParams.get('startTime'),'60000000');
    return new Response(JSON.stringify([row(60_000_000,60_059_999)]),{status:200});
  };
  const result=await fetchHistoricalFuturesCandles({
    symbol:'BTCUSDT',interval:'1m',startTime:0,endTime:60_059_999,now:100_000_000,fetcher,
  });
  assert.equal(calls,2);
  assert.equal(result.candles.length,1001);
  assert.equal(result.candles[1000].openTime,60_000_000);
});
