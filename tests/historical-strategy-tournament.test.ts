import test from 'node:test';
import assert from 'node:assert/strict';
import { runHistoricalStrategyTournament, toStrategyOutcomeRecords, type TournamentCandle } from '../lib/dro-cognitive-core/historical-strategy-tournament';

function sampleCandles(count=360):TournamentCandle[]{
  const rows:TournamentCandle[]=[];
  let price=100;
  for(let i=0;i<count;i++){
    const open=price;
    const drift=i%80<40?.16:-.12;
    const wave=Math.sin(i/3)*.55;
    const close=Math.max(1,open+drift+wave);
    rows.push({openTime:i*60_000,closeTime:(i+1)*60_000-1,open,high:Math.max(open,close)+.45,low:Math.min(open,close)-.45,close,volume:100+(i%11)*12});
    price=close;
  }
  return rows;
}
const config={sourceId:'binance-usdm-futures',symbol:'BTCUSDT',interval:'1m',minimumValidationSamples:2};

test('tournament evaluates all twelve named strategies on the same chronological dataset',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config,now:2_000_000_000_000});
  assert.equal(report.results.length,12);
  assert.equal(report.source.candleCount,360);
  assert.equal(report.policy.selectionUses,'VALIDATION_ONLY');
  assert.equal(report.policy.testSetIsReportingOnly,true);
  assert.equal(report.execution.entry,'NEXT_CANDLE_OPEN');
  assert.equal(report.execution.ambiguousIntrabar,'STOP_FIRST');
  assert.ok(report.results.some(x=>x.strategyId==='trend-following'));
});

test('strategies requiring unavailable derivatives and microstructure evidence are blocked',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config});
  for(const id of ['liquidity-imbalance','orderflow-confirmation','funding-contrarian','open-interest-breakout','liquidation-reversal','multi-timeframe-confluence','news-event-filter']){
    const row=report.results.find(x=>x.strategyId===id)!;
    assert.equal(row.status,'BLOCKED_MISSING_EVIDENCE',id);
    assert.ok(row.missingEvidence.length>0,id);
    assert.equal(row.selectionScore,null,id);
  }
});

test('a missing timestamp or malformed OHLCV row rejects the entire source series',()=>{
  const gap=sampleCandles();
  gap[100]={...gap[100],openTime:gap[100].openTime+1};
  assert.throws(()=>runHistoricalStrategyTournament({candles:gap,config}),/gap or overlap/);
  const malformed=sampleCandles();
  malformed[80]={...malformed[80],high:malformed[80].low-1};
  assert.throws(()=>runHistoricalStrategyTournament({candles:malformed,config}),/Malformed/);
});

test('invalid execution costs and partition ratios are rejected',()=>{
  assert.throws(()=>runHistoricalStrategyTournament({candles:sampleCandles(),config:{...config,feeBpsPerSide:-1}}),/invalid/);
  assert.throws(()=>runHistoricalStrategyTournament({candles:sampleCandles(),config:{...config,trainRatio:.8,validationRatio:.3,testRatio:-.1}}),/ratios/);
});

test('holdout test trades are reported separately and never used to calculate selection score',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config,now:2_000_000_000_000});
  for(const row of report.results){
    assert.ok(row.trades.every(t=>t.split==='TRAIN'||t.split==='VALIDATION'||t.split==='TEST'));
    if(row.status==='EVALUATED')assert.equal(typeof row.selectionScore,'number');
    else assert.equal(row.selectionScore,null);
  }
});


test('tournament exports stable matured outcomes with explicit chronological split labels',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config,now:2_000_000_000_000});
  const records=toStrategyOutcomeRecords(report);
  assert.ok(records.every(row=>row.id&&row.maturedAt>=row.timestamp));
  assert.ok(records.every(row=>row.split==='TRAIN'||row.split==='VALIDATION'||row.split==='TEST'));
  assert.ok(records.every(row=>row.netReturnPct>-100&&Number.isFinite(row.netReturnPct)));
  assert.equal(records.length,report.results.reduce((sum,row)=>sum+row.trades.length,0));
});


test('future or still-open candles are rejected and source identity is mandatory',()=>{
  const candles=sampleCandles();
  assert.throws(()=>runHistoricalStrategyTournament({candles,config,now:candles[200].closeTime}),/Malformed/);
  assert.throws(()=>runHistoricalStrategyTournament({candles,config:{...config,sourceId:' '},now:2_000_000_000_000}),/source/i);
});
