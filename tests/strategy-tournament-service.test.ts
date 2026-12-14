import test from 'node:test';
import assert from 'node:assert/strict';
import { executeStrategyTournament } from '../lib/strategy-tournament-service';
import type { TournamentCandle } from '../lib/dro-cognitive-core/historical-strategy-tournament';

function candles(count=360):TournamentCandle[]{
  const rows:TournamentCandle[]=[];
  let price=100;
  for(let i=0;i<count;i++){
    const open=price;
    const close=Math.max(1,open+(i%80<40?.16:-.12)+Math.sin(i/3)*.55);
    rows.push({openTime:i*60_000,closeTime:(i+1)*60_000-1,open,high:Math.max(open,close)+.45,low:Math.min(open,close)-.45,close,volume:100+(i%11)*12});
    price=close;
  }
  return rows;
}

test('service runs offline tournament and reports durable versus runtime-only ingestion',async()=>{
  const result=await executeStrategyTournament({
    candles:candles(),
    config:{sourceId:'service-fixture-'+Date.now(),symbol:'BTCUSDT',interval:'1m',minimumValidationSamples:2},
    now:2_000_000_000_000,
  });
  assert.equal(result.report.results.length,12);
  assert.equal(result.report.source.symbol,'BTCUSDT');
  assert.equal(result.ingestion.recorded,result.ingestion.persisted+result.ingestion.runtimeOnly);
  assert.equal(result.ingestion.rejected,0);
});


test('research-only tournaments do not feed incomplete-cost outcomes into strategy memory',async()=>{
  const result=await executeStrategyTournament({
    candles:candles(),
    config:{sourceId:'research-only-'+Date.now(),symbol:'BTCUSDT',interval:'1m',minimumValidationSamples:2},
    now:2_000_000_000_000,
    ingestOutcomes:false,
  });
  assert.equal(result.ingestion.skipped,true);
  assert.equal(result.ingestion.recorded,0);
  assert.equal(result.ingestion.persisted,0);
  assert.equal(result.ingestion.reason,'OUTCOME_INGESTION_DISABLED_FOR_INCOMPLETE_COST_MODEL');
});
