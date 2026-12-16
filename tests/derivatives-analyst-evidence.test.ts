import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidencePacket } from '../lib/dro-cognitive-core/evidence-registry';
import { applyAnalystEvidenceContracts } from '../lib/dro-cognitive-core/market-evidence-adapter';
import type { AnalystOpinion } from '../lib/analyst-brain';

function opinion(id: string): AnalystOpinion {
  return { id, name: id, thesis: 'fixture', direction: 'LONG', score: 40, confidence: 60,
    evidence: [], conflicts: [], independentMethod: 'fixture' };
}

test('funding, open-interest and liquidation analysts receive only timestamped matching evidence', () => {
  const now = 2_000_000;
  const packet = buildEvidencePacket([
    { key: 'futures.funding', source: 'binance-funding', providerId: 'binance', symbol: 'BTCUSDT',
      observedAt: now - 8 * 60 * 60_000, receivedAt: now, value: { rate: 0.0001 }, sourceStatus: 'healthy' },
    { key: 'futures.open_interest_history', source: 'binance-oi', providerId: 'binance', symbol: 'BTCUSDT',
      observedAt: now - 5 * 60_000, receivedAt: now, value: { changePct: 0.7 }, sourceStatus: 'healthy' },
    { key: 'futures.liquidations', source: 'binance-force-order', providerId: 'binance', symbol: 'BTCUSDT',
      observedAt: now - 10 * 60_000, receivedAt: now, value: { observedEvents: 2, coverage: 'THROTTLED_SNAPSHOTS' },
      sourceStatus: 'healthy' },
  ], 'BTCUSDT', '5m', { nowMs: now, maxAgeMsByKey: {
    'futures.funding': 9 * 60 * 60_000,
    'futures.open_interest_history': 10 * 60_000,
    'futures.liquidations': 30 * 60_000,
  } });
  const result = applyAnalystEvidenceContracts(
    ['futures', 'funding', 'oi', 'liquidation'].map(opinion), packet,
  );
  assert.equal(result.eligible.length, 4);
  assert.ok(result.opinions.every(row => row.evidenceStatus === 'READY'));
});

test('missing derivatives archive evidence keeps the relevant analysts in NO_DATA', () => {
  const now = 2_000_000;
  const packet = buildEvidencePacket([], 'BTCUSDT', '5m', { nowMs: now });
  const result = applyAnalystEvidenceContracts(
    ['futures', 'funding', 'oi', 'liquidation'].map(opinion), packet,
  );
  assert.equal(result.eligible.length, 0);
  assert.equal(result.noDataCount, 4);
  assert.ok(result.opinions.every(row => row.direction === 'NEUTRAL' && row.score === 0));
});
