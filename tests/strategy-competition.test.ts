import { recordStrategyOutcome, getStrategyTrackRecords } from '../lib/analyst-memory';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStrategyCompetitionReport, toStrategyTrackRecords, type StrategyOutcomeRecord } from '../lib/dro-cognitive-core/strategy-competition';

function rows(strategyId:string,split:StrategyOutcomeRecord['split'],returns:number[],symbol='BTCUSDT',regime='TREND_UP',start=1):StrategyOutcomeRecord[]{
 return returns.map((netReturnPct,i)=>({id:`${strategyId}-${split}-${symbol}-${i+start}`,strategyId,symbol,interval:'15m',regime,timestamp:1_700_000_000_000+(i+start)*60_000,maturedAt:1_700_000_000_000+(i+start)*60_000+1,split,netReturnPct}));
}
test('competition uses matured validation records for selection and keeps test metrics reporting-only',()=>{
 const outcomes=[...rows('trend-following','TRAIN',[1,2]),...rows('trend-following','VALIDATION',Array(30).fill(.4)),...rows('trend-following','TEST',Array(30).fill(9))];
 const report=buildStrategyCompetitionReport({outcomes,now:1_800_000_000_000});
 const row=report.rows[0];
 assert.equal(row.validation.samples,30);
 assert.equal(row.validation.expectancyPct,.4);
 assert.equal(row.test.samples,30);
 assert.equal(row.test.expectancyPct,9);
 assert.equal(report.policy.selectionUses,'VALIDATION_ONLY');
 assert.equal(report.policy.testSetIsReportingOnly,true);
 const adapter=toStrategyTrackRecords(report)[0];
 assert.equal(adapter.validationExpectancyPct,row.validation.expectancyLowerBoundPct);
 assert.equal(adapter.testSetUsedForSelection,false);
});

test('strategies are evaluated independently by symbol, timeframe and regime',()=>{
 const outcomes=[...rows('trend-following','VALIDATION',Array(30).fill(.5),'BTCUSDT','TREND_UP'),...rows('trend-following','VALIDATION',Array(30).fill(-.5),'ETHUSDT','SIDEWAYS')];
 const report=buildStrategyCompetitionReport({outcomes,now:1_800_000_000_000});
 assert.equal(report.rows.length,2);
 assert.notEqual(report.rows[0].selectionScore,report.rows[1].selectionScore);
 assert.ok(report.rows.every(x=>x.validation.samples===30));
});

test('small samples remain ineligible and cannot produce a strategy ranking',()=>{
 const report=buildStrategyCompetitionReport({outcomes:rows('momentum-continuation','VALIDATION',[8,7,9]),now:1_800_000_000_000});
 assert.equal(report.rows[0].eligibility,'INSUFFICIENT_VALIDATION');
 assert.equal(report.rows[0].selectionScore,null);
 assert.equal(toStrategyTrackRecords(report).length,0);
});

test('duplicate, immature, future-dated and outlier records are excluded',()=>{
 const valid=rows('mean-reversion','VALIDATION',Array(30).fill(.2));
 const duplicate={...valid[0],id:valid[0].id};
 const bad={...valid[1],id:'immature',maturedAt:1_900_000_000_000};
 const future={...valid[2],id:'future',timestamp:1_900_000_000_000,maturedAt:1_900_000_000_001};
 const outlier={...valid[3],id:'outlier',netReturnPct:80};
 const report=buildStrategyCompetitionReport({outcomes:[...valid,duplicate,bad,future,outlier],now:1_800_000_000_000});
 assert.equal(report.rows[0].validation.samples,30);
 assert.ok(report.rows[0].reasons.some(x=>x.includes('Duplicate')));
 assert.ok(report.rows[0].reasons.some(x=>x.includes('Malformed')));
});

test('profit factor, expectancy and drawdown use net returns in chronological order',()=>{
 const report=buildStrategyCompetitionReport({outcomes:rows('range-fade','VALIDATION',[2,-1,2,-1,...Array(26).fill(0)]),now:1_800_000_000_000});
 const m=report.rows[0].validation;
 assert.equal(m.samples,30);
 assert.equal(m.wins,2);
 assert.equal(m.losses,2);
 assert.equal(m.expectancyPct,Number((2/30).toFixed(6)));
 assert.equal(m.profitFactor,2);
 assert.ok((m.maxDrawdownPct??0)>0);
});

test('test-only strategies are never eligible for selection',()=>{
 const report=buildStrategyCompetitionReport({outcomes:rows('liquidity-imbalance','TEST',Array(40).fill(3)),now:1_800_000_000_000});
 assert.equal(report.rows[0].test.samples,40);
 assert.equal(report.rows[0].validation.samples,0);
 assert.equal(report.rows[0].eligibility,'INSUFFICIENT_VALIDATION');
});

test('persisted strategy memory feeds only explicit validation records into the router adapter',()=>{
 const strategyId='test-persisted-strategy-'+Date.now();
 for(let i=0;i<30;i++)recordStrategyOutcome({strategyId,symbol:'BTCUSDT',regime:'TREND_UP',interval:'15m',split:'VALIDATION',netReturnPct:.35,sourceId:'validation-trade-'+i});
 for(let i=0;i<40;i++)recordStrategyOutcome({strategyId:'test-only-'+strategyId,symbol:'BTCUSDT',regime:'TREND_UP',interval:'15m',split:'TEST',netReturnPct:5,sourceId:'test-trade-'+i});
 const history=getStrategyTrackRecords('BTCUSDT','15m','TREND_UP');
 const validation=history.find(x=>x.strategyId===strategyId);
 assert.ok(validation);
 assert.equal(validation!.samples,30);
 assert.equal(validation!.validationExpectancyPct,.35);
 assert.equal(history.some(x=>x.strategyId==='test-only-'+strategyId),false);
});
