import test from 'node:test';
import assert from 'node:assert/strict';
import { selectAdaptiveStrategy, type StrategyContext } from '../lib/dro-cognitive-core/adaptive-strategy-router';

const base:StrategyContext={
 regime:'TREND_UP',trend:'UP',rsi:61,volatilityHigh:false,volumeExpansion:true,priceOutsideBand:'UPPER',
 orderBookAvailable:true,orderBookImbalance:.24,tradesAvailable:true,fundingAvailable:true,fundingRate:0.0001,
 openInterestChangeAvailable:false,openInterestChangePct:null,liquidationFeedAvailable:false,newsAvailable:true,breakingNews:false,
 multiTimeframeConflict:false,scenarioDirection:'LONG',riskScore:12,
};

test('router exposes the expanded library and selects an evidence-ready contextual archetype',()=>{
 const result=selectAdaptiveStrategy({context:base,symbol:'BTCUSDT',interval:'15m'});
 assert.equal(result.version,'dro-adaptive-strategy-router-v1');
 assert.equal(result.status,'SELECTED');
 assert.ok(result.candidates.length>=12);
 assert.ok(result.selected);
 assert.equal(result.selected!.readiness,'READY');
 assert.equal(result.selected!.direction,'LONG');
 assert.ok(result.selected!.fitScore>=55);
 assert.equal(result.policy.testSetMayInfluenceSelection,false);
 assert.equal(result.strategyLibrary.totalBlueprints,512);
 assert.equal(result.strategyLibrary.archetypes,16);
 assert.equal(result.strategyLibrary.supportedArchetypes,12);
 assert.equal(result.strategyLibrary.researchOnlyArchetypes,4);
 assert.equal(result.strategyLibrary.variantSelection,'PENDING_VARIANT_BACKTEST');
});

test('correlated strategy archetypes do not count as independent directional support',()=>{
 const result=selectAdaptiveStrategy({context:base,symbol:'BTCUSDT',interval:'15m'});
 const groups=result.independentCandidates.map(candidate=>candidate.correlationGroup);
 assert.equal(new Set(groups).size,groups.length);
 assert.ok(result.correlatedAlternatives.some(item=>item.strategyId==='momentum-continuation'&&item.correlatedWith==='trend-following'));
 assert.equal(result.policy.correlationAdjustedSelection,true);
 assert.ok(result.independentCandidates.length<result.candidates.filter(x=>x.readiness==='READY'&&x.direction!=='NEUTRAL'&&x.fitScore>=55).length);
});
test('near-equal eligible strategies with opposite directions force NO_TRADE',()=>{
 const result=selectAdaptiveStrategy({context:{...base,rsi:72},symbol:'BTCUSDT',interval:'15m'});
 assert.equal(result.status,'NO_TRADE');
 assert.equal(result.selected,null);
 assert.ok(result.abstentionReasons.some(x=>x.includes('Competing evidence-ready strategies disagree')));
 assert.equal(result.policy.opposingStrategyConflictMargin,8);
});
test('missing strategy-specific evidence blocks strategies rather than fabricating readiness',()=>{
 const result=selectAdaptiveStrategy({context:{...base,orderBookAvailable:false,orderBookImbalance:null,tradesAvailable:false},symbol:'BTCUSDT',interval:'5m'});
 const liquidity=result.candidates.find(x=>x.id==='liquidity-imbalance')!;
 const orderflow=result.candidates.find(x=>x.id==='orderflow-confirmation')!;
 assert.equal(liquidity.readiness,'BLOCKED');
 assert.ok(liquidity.missingEvidence.includes('order book'));
 assert.equal(orderflow.readiness,'BLOCKED');
});

test('critical risk, breaking news, and timeframe conflict force NO_TRADE',()=>{
 for(const context of [{...base,riskScore:90},{...base,breakingNews:true},{...base,multiTimeframeConflict:true}]){
  const result=selectAdaptiveStrategy({context,symbol:'BTCUSDT',interval:'15m'});
  assert.equal(result.status,'NO_TRADE');
  assert.equal(result.selected,null);
  assert.ok(result.abstentionReasons.length>0);
 }
});

test('validation history is shrunk at low sample size and test-set metrics are never selected',()=>{
 const history=[
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:3,validationExpectancyPct:5,validationProfitFactor:4,validationMaxDrawdownPct:1},
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:100,validationExpectancyPct:99,validationProfitFactor:99,validationMaxDrawdownPct:0,testSetUsedForSelection:true},
 ];
 const result=selectAdaptiveStrategy({context:base,symbol:'BTCUSDT',interval:'15m',history});
 const trend=result.candidates.find(x=>x.id==='trend-following')!;
 assert.equal(trend.historicalEvidence.samples,3);
 assert.equal(trend.historicalEvidence.shrinkage,0.091);
 assert.equal(trend.historicalEvidence.expectancyPct,5);
});

test('regime and symbol-specific history cannot leak across contexts',()=>{
 const history=[{strategyId:'trend-following',regime:'TREND_DOWN',symbol:'ETHUSDT',interval:'15m',samples:90,validationExpectancyPct:8,validationProfitFactor:2,validationMaxDrawdownPct:4}];
 const result=selectAdaptiveStrategy({context:base,symbol:'BTCUSDT',interval:'15m',history});
 const trend=result.candidates.find(x=>x.id==='trend-following')!;
 assert.equal(trend.historicalEvidence.samples,0);
 assert.equal(trend.historicalEvidence.expectancyPct,null);
});
test('malformed validation history is excluded before it can affect strategy ranking',()=>{
 const malformed=[
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:-4,validationExpectancyPct:90,validationProfitFactor:5,validationMaxDrawdownPct:1},
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:40,validationExpectancyPct:90,validationProfitFactor:-1,validationMaxDrawdownPct:1},
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:40,validationExpectancyPct:90,validationProfitFactor:2,validationMaxDrawdownPct:-1},
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:40,validationExpectancyPct:90,validationProfitFactor:2,validationMaxDrawdownPct:101},
  {strategyId:'trend-following',regime:'TREND_UP',symbol:'BTCUSDT',interval:'15m',samples:40,validationExpectancyPct:90,validationProfitFactor:2,validationMaxDrawdownPct:1,testSetUsedForSelection:true},
 ];
 const result=selectAdaptiveStrategy({context:base,symbol:'BTCUSDT',interval:'15m',history:malformed});
 const trend=result.candidates.find(x=>x.id==='trend-following')!;
 assert.equal(trend.historicalEvidence.samples,0);
 assert.equal(trend.historicalEvidence.expectancyPct,null);
 assert.equal(trend.historicalEvidence.profitFactor,null);
});
test('open-interest strategy blocks absent percentages and rejects non-finite percentages',()=>{
 for(const value of [null,undefined]){
  const context={...base,openInterestChangeAvailable:true,openInterestChangePct:value as number|null|undefined};
  const result=selectAdaptiveStrategy({context,symbol:'BTCUSDT',interval:'15m'});
  const candidate=result.candidates.find(x=>x.id==='open-interest-breakout')!;
  assert.equal(candidate.readiness,'BLOCKED');
  assert.ok(candidate.missingEvidence.includes('open-interest change percentage'));
 }
 for(const value of [Number.NaN,Number.POSITIVE_INFINITY]){
  const result=selectAdaptiveStrategy({context:{...base,openInterestChangeAvailable:true,openInterestChangePct:value},symbol:'BTCUSDT',interval:'15m'});
  assert.equal(result.status,'NO_TRADE');
  assert.equal(result.selected,null);
  assert.equal(result.candidates.length,0);
  assert.ok(result.abstentionReasons.some(x=>x.includes('Invalid strategy context')));
 }
});
test('invalid numeric context fails closed before any strategy score is computed',()=>{
 const invalidContexts=[
  {...base,rsi:Number.NaN},
  {...base,rsi:101},
  {...base,orderBookImbalance:Number.POSITIVE_INFINITY},
  {...base,orderBookImbalance:1.5},
  {...base,fundingRate:Number.NaN},
  {...base,openInterestChangePct:-100},
 ];
 for(const context of invalidContexts){
  const result=selectAdaptiveStrategy({context,symbol:'BTCUSDT',interval:'15m'});
  assert.equal(result.status,'NO_TRADE');
  assert.equal(result.selected,null);
  assert.equal(result.candidates.length,0);
  assert.ok(result.abstentionReasons.some(x=>x.includes('Invalid strategy context')));
 }
});
test('invalid risk score fails closed instead of ranking strategies with a non-finite score',()=>{
 for(const riskScore of [Number.NaN,Number.POSITIVE_INFINITY,-1,101]){
  const result=selectAdaptiveStrategy({context:{...base,riskScore},symbol:'BTCUSDT',interval:'15m'});
  assert.equal(result.status,'NO_TRADE');
  assert.equal(result.selected,null);
  assert.equal(result.candidates.length,0);
  assert.ok(result.abstentionReasons.some(x=>x.includes('Invalid strategy context')));
 }
});
test('open-interest expansion strategy requires fresh positive archived change and trade flow',()=>{
 const valid=selectAdaptiveStrategy({context:{...base,openInterestChangeAvailable:true,openInterestChangePct:0.2},symbol:'BTCUSDT',interval:'15m'});
 const candidate=valid.candidates.find(x=>x.id==='open-interest-breakout')!;
 assert.equal(candidate.readiness,'READY');
 assert.equal(candidate.direction,'LONG');
 assert.equal(candidate.fitScore,78);
 const contraction=selectAdaptiveStrategy({context:{...base,openInterestChangeAvailable:true,openInterestChangePct:-0.2},symbol:'BTCUSDT',interval:'15m'});
 assert.equal(contraction.candidates.find(x=>x.id==='open-interest-breakout')!.direction,'NEUTRAL');
 const missingFlow=selectAdaptiveStrategy({context:{...base,openInterestChangeAvailable:true,openInterestChangePct:0.2,tradesAvailable:false},symbol:'BTCUSDT',interval:'15m'});
 assert.equal(missingFlow.candidates.find(x=>x.id==='open-interest-breakout')!.readiness,'BLOCKED');
});
