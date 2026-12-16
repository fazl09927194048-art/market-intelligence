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


test('derivatives evidence is blocked unless source, validation and freshness metadata are valid',()=>{
  const candles=sampleCandles();
  const staleEvidence=candles.map(row=>({
    openTime:row.openTime,sourceId:'funding-provider-a',observedAt:row.closeTime-1000,
    receivedAt:row.closeTime+700_000,validated:true as const,fundingRate:0.001
  }));
  const stale=runHistoricalStrategyTournament({candles,config,evidence:staleEvidence,now:2_000_000_000_000});
  const staleRow=stale.results.find(x=>x.strategyId==='funding-contrarian')!;
  assert.equal(staleRow.status,'BLOCKED_MISSING_EVIDENCE');
  assert.deepEqual(staleRow.missingEvidence,['fundingRate']);

  const freshEvidence=candles.map(row=>({
    openTime:row.openTime,sourceId:'funding-provider-a',observedAt:row.closeTime-1000,
    receivedAt:row.closeTime+1000,validated:true as const,fundingRate:0.001
  }));
  const fresh=runHistoricalStrategyTournament({candles,config,evidence:freshEvidence,now:2_000_000_000_000});
  const freshRow=fresh.results.find(x=>x.strategyId==='funding-contrarian')!;
  assert.notEqual(freshRow.status,'BLOCKED_MISSING_EVIDENCE');
});

test('partition report accounts for horizon observations purged at boundaries',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config:{...config,horizonBars:8},now:2_000_000_000_000});
  assert.equal(report.partitions.purgedTrain,9);
  assert.equal(report.partitions.purgedValidation,9);
});


test('news strategy requires a positive validation flag, not merely a present false value',()=>{
  const candles=sampleCandles();
  const evidence=candles.map(row=>({
    openTime:row.openTime,sourceId:'verified-news-feed',observedAt:row.closeTime-1000,
    receivedAt:row.closeTime+1000,validated:true as const,newsDirection:'BULLISH' as const,newsValidated:false
  }));
  const report=runHistoricalStrategyTournament({candles,config,evidence,now:2_000_000_000_000});
  const news=report.results.find(x=>x.strategyId==='news-event-filter')!;
  assert.equal(news.status,'BLOCKED_MISSING_EVIDENCE');
  assert.deepEqual(news.missingEvidence,['newsValidated']);
});


test('strategy reports include independent train, validation and test metrics per observed market regime',()=>{
  const report=runHistoricalStrategyTournament({candles:sampleCandles(),config,now:2_000_000_000_000});
  const trend=report.results.find(x=>x.strategyId==='trend-following')!;
  assert.ok(Array.isArray(trend.regimeBreakdown));
  for(const row of trend.regimeBreakdown){
    assert.ok(['TREND_UP','TREND_DOWN','SIDEWAYS','HIGH_VOLATILITY','UNKNOWN'].includes(row.regime));
    assert.equal(row.train.samples+row.validation.samples+row.test.samples,
      trend.trades.filter(t=>t.regime===row.regime).length);
  }
});


test('sparse auxiliary evidence cannot unlock an evidence-dependent strategy',()=>{
  const candles=sampleCandles();
  const evidence=candles.slice(0,20).map(row=>({
    openTime:row.openTime,sourceId:'funding-provider-a',observedAt:row.closeTime-1000,
    receivedAt:row.closeTime+1000,validated:true as const,fundingRate:0.001
  }));
  const report=runHistoricalStrategyTournament({candles,config,evidence,now:2_000_000_000_000});
  const funding=report.results.find(x=>x.strategyId==='funding-contrarian')!;
  assert.equal(funding.status,'BLOCKED_MISSING_EVIDENCE');
  assert.deepEqual(funding.missingEvidence,['fundingRate']);
});


test('tournament report discloses validated auxiliary evidence provenance and coverage',()=>{
  const candles=sampleCandles();
  const evidence=candles.map(row=>({
    openTime:row.openTime,sourceId:'funding-archive-A',observedAt:row.closeTime-1000,
    receivedAt:row.closeTime+1000,validated:true as const,fundingRate:0.001
  }));
  const report=runHistoricalStrategyTournament({candles,config,evidence,now:2_000_000_000_000});
  assert.deepEqual(report.source.evidenceSources,['funding-archive-A']);
  assert.equal(report.source.evidenceCoveragePct,100);
});


test('rejects invalid tournament clock, horizon and sample thresholds',()=>{
  const candles=sampleCandles();
  assert.throws(()=>runHistoricalStrategyTournament({candles,config,now:NaN}),/clock/);
  assert.throws(()=>runHistoricalStrategyTournament({candles,config:{...config,horizonBars:1.5}}),/Horizon/);
  assert.throws(()=>runHistoricalStrategyTournament({candles,config:{...config,minimumValidationSamples:NaN}}),/sample count/);
  assert.throws(()=>runHistoricalStrategyTournament({candles,config:{...config,feeBpsPerSide:1001}}),/risk parameters/);
});
