import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTimeframeView} from '../lib/multi-timeframe';
import type {Candle} from '../lib/market-advanced';

function candles(values:number[]):Candle[]{
 return values.map((close,index)=>({openTime:index*60_000,open:close-.1,high:close+.2,low:close-.2,close,volume:100,closeTime:(index+1)*60_000-1}));
}

test('classifies a sustained rising timeframe from validated candles',()=>{
 const view=buildTimeframeView('15m',candles(Array.from({length:20},(_,i)=>100+i)));
 assert.equal(view.trend,'BULLISH');
 assert.equal(view.momentum,'BULLISH');
 assert.equal(view.sampleSize,20);
});

test('keeps flat timeframe neutral instead of forcing a direction',()=>{
 const view=buildTimeframeView('1h',candles(Array.from({length:20},()=>100)));
 assert.equal(view.trend,'NEUTRAL');
 assert.equal(view.momentum,'NEUTRAL');
});

test('marks short or invalid history as unknown',()=>{
 const view=buildTimeframeView('5m',candles([100,101,102,103]));
 assert.equal(view.trend,'UNKNOWN');
 assert.equal(view.confidence,0);
});
