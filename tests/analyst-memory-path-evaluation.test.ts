import test from 'node:test';
import assert from 'node:assert/strict';
import { remember, evaluateMaturedPredictions, getAnalystMemory, getAnalystProfile } from '../lib/analyst-memory';

test('analyst memory learns only from a fully matured contiguous Futures candle path',()=>{
 const analystId='path-learning-'+Date.now();
 const prediction=remember({analystId,kind:'PREDICTION',symbol:'BTCUSDT',regime:'TREND_UP',
  summary:'LONG forecast',evidence:['interval:1m','pathStartAt:1000'],tags:['LONG','TREND_UP','interval:1m'],confidence:75});
 const candles=Array.from({length:8},(_,i)=>({openTime:1000+i*60000,closeTime:1000+(i+1)*60000-1,
  open:i===0?100:100+i*.5,high:101+i*.5,low:99+i*.5,close:100+i*.5}));
 const incomplete=evaluateMaturedPredictions('BTCUSDT','1m',candles.slice(0,7),'TREND_UP',500000);
 assert.equal(incomplete.evaluated,0);
 assert.equal(incomplete.incomplete,1);
 const result=evaluateMaturedPredictions('BTCUSDT','1m',candles,'TREND_UP',500000);
 assert.equal(result.evaluated,1);
 const outcome=getAnalystMemory(analystId).find(row=>row.kind==='OUTCOME');
 assert.ok(outcome);
 assert.ok(outcome!.evidence.includes('predictionId:'+prediction.id));
 assert.ok(outcome!.evidence.some(value=>value.startsWith('MFE:')));
 assert.ok(outcome!.evidence.some(value=>value.startsWith('MAE:')));
 assert.equal(getAnalystProfile(analystId).evaluatedPredictions,1);
});

test('the same forecast boundary cannot be counted twice after it is evaluated',()=>{
 const analystId='path-dedupe-'+Date.now();
 remember({analystId,kind:'PREDICTION',symbol:'ETHUSDT',regime:'TREND_UP',
  summary:'LONG forecast',evidence:['interval:1m','pathStartAt:1000'],tags:['LONG','TREND_UP','interval:1m'],confidence:70});
 const candles=Array.from({length:8},(_,i)=>({openTime:1000+i*60000,closeTime:1000+(i+1)*60000-1,
  open:100,high:102,low:99,close:101}));
 assert.equal(evaluateMaturedPredictions('ETHUSDT','1m',candles,'TREND_UP',500000).evaluated,1);
 assert.equal(evaluateMaturedPredictions('ETHUSDT','1m',candles,'TREND_UP',500000).evaluated,0);
});
