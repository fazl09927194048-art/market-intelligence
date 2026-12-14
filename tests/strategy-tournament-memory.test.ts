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

test('tournament memory ingestion preserves source time, maturity time and split',()=>{
  const result=recordStrategyTournamentOutcomes([outcome],sourceId);
  assert.deepEqual(result,{recorded:1,duplicates:0,rejected:0});
  const rows=getAnalystMemory('strategy:'+strategyId,20);
  const stored=rows.find(row=>row.evidence.includes('tournamentTradeId:'+tradeId));
  assert.ok(stored);
  assert.ok(stored!.evidence.includes('sourceTimestamp:1730000000000'));
  assert.ok(stored!.evidence.includes('maturedAt:1730000480000'));
  assert.ok(stored!.evidence.includes('split:VALIDATION'));
  assert.ok(stored!.evidence.includes('sourceId:'+sourceId));
});

test('replaying the same tournament trade is idempotent',()=>{
  const result=recordStrategyTournamentOutcomes([outcome],sourceId);
  assert.deepEqual(result,{recorded:0,duplicates:1,rejected:0});
});

test('invalid maturity ordering and missing provenance are rejected',()=>{
  const bad={...outcome,id:tradeId+':bad',maturedAt:outcome.timestamp-1};
  const result=recordStrategyTournamentOutcomes([bad],' ');
  assert.deepEqual(result,{recorded:0,duplicates:0,rejected:1});
  const result2=recordStrategyTournamentOutcomes([bad],sourceId);
  assert.deepEqual(result2,{recorded:0,duplicates:0,rejected:1});
});
