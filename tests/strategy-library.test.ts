import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRO_STRATEGY_LIBRARY,
  DRO_STRATEGY_LIBRARY_SIZE,
  rankStrategyLibrary,
  type StrategyValidationRecord,
} from '../lib/dro-cognitive-core/strategy-library';

function record(overrides: Partial<StrategyValidationRecord> = {}): StrategyValidationRecord {
  return {
    strategyId: DRO_STRATEGY_LIBRARY[0].id,
    symbol: 'BTCUSDT',
    interval: '15m',
    regime: 'TREND_UP',
    split: 'VALIDATION',
    samples: 60,
    netExpectancyPct: 0.35,
    profitFactor: 1.6,
    maxDrawdownPct: 8,
    matured: true,
    sourceId: 'historical-futures-archive',
    evaluatedAt: 1_900_000_000_000,
    ...overrides,
  };
}

test('library contains 512 unique deterministic parameterized blueprints', () => {
  assert.equal(DRO_STRATEGY_LIBRARY_SIZE, 512);
  assert.equal(DRO_STRATEGY_LIBRARY.length, 512);
  assert.equal(new Set(DRO_STRATEGY_LIBRARY.map(x => x.id)).size, 512);
  assert.equal(new Set(DRO_STRATEGY_LIBRARY.map(x => x.family)).size, 16);
  assert.ok(DRO_STRATEGY_LIBRARY.every(x => x.parameters.fastPeriod < x.parameters.slowPeriod));
});

test('unsupported research archetypes are explicitly marked and cannot be ranked', () => {
  const experimental = DRO_STRATEGY_LIBRARY.find(x => x.family === 'vwap-reversion')!;
  const result = rankStrategyLibrary({
    symbol: 'BTCUSDT', interval: '15m', regime: 'TREND_UP',
    records: [record({ strategyId: experimental.id })], now: 2_000_000_000_000,
  });
  assert.equal(result.status, 'NO_VALIDATED_CANDIDATE');
  assert.equal(result.ranked.length, 0);
});

test('only matured validation evidence matching symbol, timeframe and regime can rank', () => {
  const base = record();
  const result = rankStrategyLibrary({
    symbol: 'BTCUSDT', interval: '15m', regime: 'TREND_UP', now: 2_000_000_000_000,
    records: [
      base,
      record({ strategyId: DRO_STRATEGY_LIBRARY[1].id, split: 'TEST' }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[2].id, split: 'TRAIN' }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[3].id, samples: 29 }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[4].id, symbol: 'ETHUSDT' }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[5].id, interval: '1h' }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[6].id, regime: 'SIDEWAYS' }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[7].id, evaluatedAt: 2_000_000_000_001 }),
    ],
  });
  assert.equal(result.status, 'RANKED');
  assert.deepEqual(result.ranked.map(x => x.blueprint.id), [base.strategyId]);
  assert.equal(result.policy.testSetUsedForSelection, false);
  assert.ok(result.blockedCount >= 7);
});

test('non-positive expectancy, profit factor at or below one and excessive drawdown are rejected', () => {
  const result = rankStrategyLibrary({
    symbol: 'BTCUSDT', interval: '15m', regime: 'TREND_UP', now: 2_000_000_000_000,
    records: [
      record({ strategyId: DRO_STRATEGY_LIBRARY[0].id, netExpectancyPct: 0 }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[1].id, profitFactor: 1 }),
      record({ strategyId: DRO_STRATEGY_LIBRARY[2].id, maxDrawdownPct: 21 }),
    ],
  });
  assert.equal(result.status, 'NO_VALIDATED_CANDIDATE');
});

test('library ranking rejects invalid identity and policy settings', () => {
  assert.throws(() => rankStrategyLibrary({
    symbol: 'bad symbol', interval: '15m', regime: 'TREND_UP', records: [],
  }), /valid symbol/);
  assert.throws(() => rankStrategyLibrary({
    symbol: 'BTCUSDT', interval: '15m', regime: 'TREND_UP', records: [], minimumSamples: 10,
  }), /policy/);
});
