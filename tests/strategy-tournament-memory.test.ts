import test from 'node:test';
import assert from 'node:assert/strict';
import { getAnalystMemory, recordStrategyTournamentOutcomes } from '../lib/analyst-memory';

const sourceId='test-fixture:memory-ingestion-v1';
const strategyId='trend-following';
const tradeId=sourceId+':BTCUSDT:1m:'+strategyId+':1730000000000';
const outcome={
  id:tradeId,strategyId,symbol:'BTCUSDT',interval:'1m',regime:'TREND_UP' as const,
  timestamp:1730000000000,maturedAt:1730000480000,split:'VALIDATION' as const,netReturnPct:0.42
};

test('tournament memory ingestion preserves source time, maturity time and split',async()=>{
  const result=await recordStrategyTournamentOutcomes([outcome],sourceId);
  assert.equal(result.recorded,1);
  assert.equal(result.duplicates,0);
  assert.equal(result.rejected,0);
  assert.equal(result.recorded,result.persisted+result.runtimeOnly);
  const rows=getAnalystMemory('strategy:'+strategyId,20);
  const stored=rows.find(row=>row.evidence.includes('tournamentTradeId:'+tradeId));
  assert.ok(stored);
  assert.equal(stored!.id,'strategy-outcome:'+tradeId);
  assert.ok(stored!.evidence.includes('sourceTimestamp:1730000000000'));
  assert.ok(stored!.evidence.includes('maturedAt:1730000480000'));
  assert.ok(stored!.evidence.includes('split:VALIDATION'));
  assert.ok(stored!.evidence.includes('sourceId:'+sourceId));
});

test('replaying the same tournament trade is idempotent',async()=>{
  const result=await recordStrategyTournamentOutcomes([outcome],sourceId);
  assert.equal(result.recorded,0);
  assert.equal(result.duplicates,1);
  assert.equal(result.rejected,0);
});

test('invalid maturity ordering and missing provenance are rejected',async()=>{
  const bad={...outcome,id:tradeId+':bad',maturedAt:outcome.timestamp-1};
  const result=await recordStrategyTournamentOutcomes([bad],' ');
  assert.equal(result.recorded,0);
  assert.equal(result.duplicates,0);
  assert.equal(result.rejected,1);
  const result2=await recordStrategyTournamentOutcomes([bad],sourceId);
  assert.equal(result2.recorded,0);
  assert.equal(result2.duplicates,0);
  assert.equal(result2.rejected,1);
});


test('different tournament trades with identical returns retain unique memory identities',async()=>{
  const first={...outcome,id:tradeId+':first'};
  const second={...outcome,id:tradeId+':second'};
  const result=await recordStrategyTournamentOutcomes([first,second],sourceId);
  assert.equal(result.recorded,2);
  const rows=getAnalystMemory('strategy:'+strategyId,20);
  assert.notEqual(
    rows.find(row=>row.evidence.includes('tournamentTradeId:'+first.id))?.id,
    rows.find(row=>row.evidence.includes('tournamentTradeId:'+second.id))?.id,
  );
});
