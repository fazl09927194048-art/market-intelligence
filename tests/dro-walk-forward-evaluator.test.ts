import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHypothesisPath, evaluateDirectionalForecastPath, splitWalkForward, splitPurgedWalkForward, summarizeNetReturns, type EvaluationCandle } from '../lib/dro-cognitive-core/walk-forward-evaluator';

const hypothesis = { predictionAt:0, side:'LONG' as const, entry:100, stopLoss:95, takeProfit:110, horizonMs:20, feeBpsPerSide:5, slippageBpsPerSide:2 };
const candles:EvaluationCandle[]=[
 {openTime:0,closeTime:10,open:100,high:103,low:99,close:102},
 {openTime:10,closeTime:20,open:102,high:105,low:101,close:104},
];

test('evaluates a complete closed path and reports net return, excursions and no-trade counterfactual',()=>{
 const r=evaluateHypothesisPath(hypothesis,candles,30);
 assert.equal(r.status,'EVALUATED'); assert.equal(r.exitReason,'HORIZON');
 assert.equal(r.grossReturnPct,4); assert.equal(r.netReturnPct,3.86);
 assert.equal(r.maxFavorableExcursionPct,5); assert.equal(r.maxAdverseExcursionPct,1);
 assert.equal(r.noTrade?.missedGainPct,3.86);
});

test('rejects look-ahead by refusing a horizon that has not matured',()=>{
 assert.equal(evaluateHypothesisPath(hypothesis,candles,19).status,'INCOMPLETE');
});

test('marks missing candle history incomplete instead of inventing a path',()=>{
 assert.equal(evaluateHypothesisPath(hypothesis,[candles[1]],30).status,'INCOMPLETE');
});

test('conservatively assumes stop-first when one candle touches stop and target',()=>{
 const both=[{openTime:0,closeTime:20,open:100,high:111,low:94,close:105}];
 const r=evaluateHypothesisPath(hypothesis,both,30);
 assert.equal(r.exitReason,'STOP_LOSS'); assert.equal(r.netReturnPct,-5.14);
});

test('walk-forward split is strictly chronological and disjoint',()=>{
 const rows=Array.from({length:10},(_,i)=>({at:i+1,value:i}));
 const split=splitWalkForward(rows,x=>x.at);
 assert.deepEqual(split.train.map(x=>x.at),[1,2,3,4,5,6]);
 assert.deepEqual(split.validation.map(x=>x.at),[7,8]);
 assert.deepEqual(split.test.map(x=>x.at),[9,10]);
 assert.ok(split.trainEnd! < split.validationEnd! && split.validationEnd! < split.testEnd!);
});

test('walk-forward refuses duplicate timestamps and invalid ratios',()=>{
 assert.throws(()=>splitWalkForward([{at:1},{at:1},{at:2},{at:3},{at:4}],x=>x.at),/unique/);
 assert.throws(()=>splitWalkForward(Array.from({length:6},(_,at)=>({at})),x=>x.at,{train:.8,validation:.3,test:-.1}),/ratios/);
});

test('performance summary uses net returns, expectancy, profit factor and drawdown',()=>{
 const m=summarizeNetReturns([2,-1,3,-4]);
 assert.equal(m.samples,4); assert.equal(m.winRate,.5);
 assert.equal(m.expectancyPct,0); assert.equal(m.profitFactor,1);
 assert.equal(m.maxDrawdownPct,4);
});

test('directional forecast evaluator enters at next candle open and applies explicit round-trip costs',()=>{
 const path:EvaluationCandle[]=[
  {openTime:1000,closeTime:1999,open:100,high:103,low:99,close:102},
  {openTime:2000,closeTime:2999,open:102,high:105,low:101,close:104},
 ];
 const r=evaluateDirectionalForecastPath({predictionAt:1000,side:'LONG',horizonMs:2000,feeBpsPerSide:5,slippageBpsPerSide:2},path,4000);
 assert.equal(r.status,'EVALUATED'); assert.equal(r.entryPrice,100); assert.equal(r.exitPrice,104);
 assert.equal(r.grossReturnPct,4); assert.equal(r.netReturnPct,3.86);
 assert.equal(r.maxFavorableExcursionPct,5); assert.equal(r.maxAdverseExcursionPct,1);
 assert.equal(r.noTrade?.missedGainPct,3.86);
});

test('directional forecast evaluator refuses gaps and partial first candles',()=>{
 const base:EvaluationCandle[]=[
  {openTime:1000,closeTime:1999,open:100,high:103,low:99,close:102},
  {openTime:2001,closeTime:3000,open:102,high:105,low:101,close:104},
 ];
 const args={predictionAt:1000,side:'LONG' as const,horizonMs:2000,feeBpsPerSide:0,slippageBpsPerSide:0};
 assert.equal(evaluateDirectionalForecastPath(args,base,4000).status,'INCOMPLETE');
 assert.equal(evaluateDirectionalForecastPath({...args,predictionAt:999},base,4000).status,'INCOMPLETE');
});

test('directional forecast evaluator does not score a horizon before it matures',()=>{
 const path:EvaluationCandle[]=[
  {openTime:1000,closeTime:1999,open:100,high:103,low:99,close:102},
  {openTime:2000,closeTime:2999,open:102,high:105,low:101,close:104},
 ];
 assert.equal(evaluateDirectionalForecastPath({predictionAt:1000,side:'LONG',horizonMs:2000,feeBpsPerSide:0,slippageBpsPerSide:0},path,2999).status,'INCOMPLETE');
});

test('purged walk-forward removes training and validation labels that overlap the next partition',()=>{
 const rows=Array.from({length:20},(_,i)=>({at:i*10+10,labelEnd:i*10+15}));
 const split=splitPurgedWalkForward(rows,row=>row.at,row=>row.labelEnd);
 assert.ok(split.purgedTrain>0);
 assert.ok(split.purgedValidation>0);
 assert.ok(split.train.every(row=>row.labelEnd<split.validation[0].at));
 assert.ok(split.validation.every(row=>row.labelEnd<split.test[0].at));
 assert.ok(split.test.length>0);
});
