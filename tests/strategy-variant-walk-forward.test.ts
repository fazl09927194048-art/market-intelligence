import test from 'node:test';
import assert from 'node:assert/strict';
import { DRO_STRATEGY_LIBRARY_SIZE } from '../lib/dro-cognitive-core/strategy-library';
import { buildRollingExtrema, rankVariantFamilyLeaders, runStrategyVariantMultiWindowResearch, runStrategyVariantWalkForward, type VariantCandle, type VariantWalkForwardRow } from '../lib/dro-cognitive-core/strategy-variant-walk-forward';

function risingCandles(count = 900): VariantCandle[] {
  const rows: VariantCandle[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + 0.2;
    rows.push({
      openTime: i * 60_000,
      closeTime: (i + 1) * 60_000 - 1,
      open,
      high: close + 0.15,
      low: open - 0.15,
      close,
      volume: 100 + (i % 7) * 3,
    });
    price = close;
  }
  return rows;
}

const config = {
  sourceId: 'test-futures-archive',
  symbol: 'BTCUSDT',
  interval: '1m',
  horizonBars: 2,
  minimumValidationSamples: 30,
};

test('family ranking keeps one validation-qualified parameter variant per strategy family', () => {
  const makeRow = (family: VariantWalkForwardRow['family'], strategyId: string, score: number, testReturn: number): VariantWalkForwardRow => ({
    strategyId, family, parameters: { fastPeriod: 8, slowPeriod: 21, rsiPeriod: 14, entryThreshold: 0.2, volatilityMultiplier: 1.5 },
    status: 'RESEARCH_ONLY', missingEvidence: [],
    train: { samples: 40, wins: 24, losses: 16, winRatePct: 60, expectancyPct: 0.2, profitFactor: 1.5, maxDrawdownPct: 5, standardErrorPct: 0.1, expectancyLowerBoundPct: 0.01 },
    validation: { samples: 40, wins: 24, losses: 16, winRatePct: 60, expectancyPct: 0.3, profitFactor: 1.6, maxDrawdownPct: 4, standardErrorPct: 0.1, expectancyLowerBoundPct: 0.02 },
    test: { samples: 20, wins: 10, losses: 10, winRatePct: 50, expectancyPct: testReturn, profitFactor: 1, maxDrawdownPct: 8, standardErrorPct: 0.1, expectancyLowerBoundPct: -0.1 },
    selectionScore: null, researchScore: score, trades: [], fundingCoverageComplete: true, purgedTrainSignals: 0, purgedValidationSignals: 0,
  });
  const rows = [
    makeRow('trend-following', 'trend:a', 2, 1),
    makeRow('trend-following', 'trend:b', 3, -99),
    makeRow('mean-reversion', 'mean:a', 1, 50),
    { ...makeRow('mean-reversion', 'mean:unfunded', 99, 99), fundingCoverageComplete: false },
  ];
  const leaders = rankVariantFamilyLeaders(rows);
  assert.equal(leaders.length, 2);
  assert.equal(new Set(leaders.map(row => row.family)).size, leaders.length);
  assert.equal(leaders.find(row => row.family === 'trend-following')?.strategyId, 'trend:b');
  assert.equal(leaders.find(row => row.family === 'mean-reversion')?.strategyId, 'mean:a');
});

test('walk-forward evaluates all 512 variants and reports independent partitions', () => {
  const report = runStrategyVariantWalkForward({
    candles: risingCandles(),
    config,
    now: 2_000_000_000_000,
  });
  assert.equal(report.results.length, DRO_STRATEGY_LIBRARY_SIZE);
  assert.equal(report.policy.totalVariants, 512);
  assert.equal(report.policy.validationOnlySelection, true);
  assert.equal(report.policy.testSetReportingOnly, true);
  assert.equal(report.policy.multipleComparisonCorrection, 'BONFERRONI_512_VARIANTS');
  assert.equal(report.policy.confidenceZScore, 3.72);
  assert.equal(report.partitions.trainCandles + report.partitions.validationCandles + report.partitions.testCandles, 900);
  assert.ok(report.partitions.purgedTrainSignals >= 0);
  assert.ok(report.partitions.purgedValidationSignals >= 0);
  assert.ok(report.results.some(row => row.status === 'BLOCKED_MISSING_EVIDENCE'));
  assert.ok(report.results.some(row => row.status === 'INSUFFICIENT_VALIDATION'));
  assert.ok(report.results.every(row => row.train.samples >= 0 && row.validation.samples >= 0 && row.test.samples >= 0));
});

test('missing funding coverage blocks research ranking and final selection', () => {
  const report = runStrategyVariantWalkForward({
    candles: risingCandles(),
    config,
    now: 2_000_000_000_000,
  });
  assert.equal(report.status, 'FUNDING_COVERAGE_INCOMPLETE');
  assert.equal(report.selected, null);
  assert.equal(report.researchLeader, null);
  assert.ok(report.funding.uncoveredTradeCount > 0);
});

test('changing only sealed TEST candles cannot change the validation research leader', () => {
  const original = risingCandles();
  const changed = risingCandles();
  let price = changed[719].close;
  for (let i = 720; i < changed.length; i++) {
    const open = price;
    const close = open - 0.35;
    changed[i] = {
      ...changed[i],
      open,
      close,
      high: open + 0.15,
      low: close - 0.15,
    };
    price = close;
  }
  const fundedConfig = { ...config, fundingCoverage: [{ startTime: 0, endTime: 900 * 60_000 }] };
  const a = runStrategyVariantWalkForward({ candles: original, config: fundedConfig, now: 2_000_000_000_000 });
  const b = runStrategyVariantWalkForward({ candles: changed, config: fundedConfig, now: 2_000_000_000_000 });
  const repeated = runStrategyVariantWalkForward({ candles: original, config: fundedConfig, now: 2_000_000_000_001 });
  assert.equal(a.source.datasetFingerprint, repeated.source.datasetFingerprint,
    'dataset fingerprint must be stable across evaluation timestamps');
  assert.equal(a.source.splitId, repeated.source.splitId,
    'split identity must be stable for identical data and partition policy');
  assert.notEqual(a.source.datasetFingerprint, b.source.datasetFingerprint,
    'revised candles must produce a new immutable dataset fingerprint');
  assert.notEqual(a.source.splitId, b.source.splitId,
    'revised candles must not reuse a prior split identity');
  assert.equal(a.researchLeader?.strategyId, b.researchLeader?.strategyId);
  assert.deepEqual(a.researchLeader?.validation, b.researchLeader?.validation);
  assert.deepEqual(
    a.familyLeaders.map(({ family, strategyId, researchScore }) => ({ family, strategyId, researchScore })),
    b.familyLeaders.map(({ family, strategyId, researchScore }) => ({ family, strategyId, researchScore })),
    'sealed TEST candles must not change validation-qualified family leaders',
  );
  const changedRows = new Map(b.results.map(row => [row.strategyId, row]));
  for (const originalRow of a.results) {
    const changedRow = changedRows.get(originalRow.strategyId);
    assert.ok(changedRow, `missing variant ${originalRow.strategyId}`);
    assert.deepEqual(changedRow.validation, originalRow.validation,
      `sealed TEST candles changed VALIDATION metrics for ${originalRow.strategyId}`);
    assert.equal(changedRow.researchScore, originalRow.researchScore,
      `sealed TEST candles changed research ranking for ${originalRow.strategyId}`);
  }
  assert.ok(a.results.some(row => {
    const changedRow = changedRows.get(row.strategyId)!;
    return JSON.stringify(row.test) !== JSON.stringify(changedRow.test);
  }), 'the modified holdout candles should change at least one TEST metric');
  assert.equal(a.selected, null);
  assert.equal(b.selected, null);
});

test('archived funding mark-price cash flows change simulated net returns', () => {
  const candles = risingCandles();
  const fundedCoverage = [{ startTime: 0, endTime: 900 * 60_000 }];
  const baseline = runStrategyVariantWalkForward({
    candles, config: { ...config, fundingCoverage: fundedCoverage }, now: 2_000_000_000_000,
  });
  const trend = baseline.results.find(row => row.family === 'trend-following' && row.trades.length > 0)!;
  const fundingEvents = [...new Set(trend.trades.map(trade => trade.exitAt))].map(fundingTime => ({
    symbol: 'BTCUSDT', fundingTime, fundingRate: 0.001, markPrice: 100,
  }));
  const withFunding = runStrategyVariantWalkForward({
    candles,
    config: { ...config, fundingCoverage: fundedCoverage, fundingEvents },
    now: 2_000_000_000_000,
  });
  const fundedTrend = withFunding.results.find(row => row.strategyId === trend.strategyId)!;
  assert.ok(fundedTrend.trades.some(trade => trade.fundingReturnPct !== null && trade.fundingReturnPct < 0));
  const baselineTrade = trend.trades.find(trade => trade.exitAt === fundingEvents[0].fundingTime)!;
  const fundedTrade = fundedTrend.trades.find(trade => trade.exitAt === fundingEvents[0].fundingTime)!;
  assert.ok(fundedTrade.netReturnPct < baselineTrade.netReturnPct);
});

test('multi-window research uses disjoint immutable windows and validation-only family aggregation', () => {
  const candles = risingCandles(1200);
  const report = runStrategyVariantMultiWindowResearch({
    candles,
    config: {
      ...config,
      fundingCoverage: [{ startTime: 0, endTime: 1200 * 60_000 }],
    },
    now: 2_000_000_000_000,
    windowSizeCandles: 600,
    maximumWindows: 2,
    minimumQualifiedWindows: 2,
  });

  assert.equal(report.version, 'dro-multi-window-walk-forward-v1');
  assert.equal(report.policy.windowCount, 2);
  assert.equal(report.policy.windowsAreDisjoint, true);
  assert.equal(report.policy.aggregationUsesValidationOnly, true);
  assert.equal(report.policy.testSetReportingOnly, true);
  assert.equal(report.policy.selected, null);
  assert.equal(report.windows.length, 2);
  assert.ok(report.windows[0].endTime < report.windows[1].startTime,
    'window candle ranges must not overlap');
  assert.notEqual(report.windows[0].datasetFingerprint, report.windows[1].datasetFingerprint);
  assert.notEqual(report.windows[0].splitId, report.windows[1].splitId);
  assert.ok(report.windows.every(window => window.report.selected === null));
  assert.ok(report.robustFamilies.every(family => family.qualifiedWindows >= 2));
  assert.ok(report.warnings.some(warning => warning.includes('not statistically independent')));
});

test('multi-window research rejects insufficient history and unsafe policy values', () => {
  assert.throws(() => runStrategyVariantMultiWindowResearch({
    candles: risingCandles(900), config, now: 2_000_000_000_000, windowSizeCandles: 600,
  }), /two complete, disjoint/);
  assert.throws(() => runStrategyVariantMultiWindowResearch({
    candles: risingCandles(1200), config, now: 2_000_000_000_000,
    windowSizeCandles: 600, maximumWindows: 2, minimumQualifiedWindows: 3,
  }), /policy is invalid/);
});

test('timeframe mismatch is rejected even when OHLCV candles are otherwise contiguous',()=>{
  assert.throws(()=>runStrategyVariantWalkForward({
    candles:risingCandles(),config:{...config,interval:'5m'},now:2_000_000_000_000,
  }),/timeframe boundary mismatch/);
});

test('five-minute candles pass only on exact UTC five-minute boundaries',()=>{
  const candles:VariantCandle[]=[];
  let price=100;
  for(let i=0;i<180;i++){
    const openTime=i*300_000;
    const closeTime=openTime+300_000-1;
    const open=price,close=open+0.2;
    candles.push({openTime,closeTime,open,high:close+0.15,low:open-0.15,close,volume:100+(i%7)*3});
    price=close;
  }
  const report=runStrategyVariantWalkForward({candles,config:{...config,interval:'5m'},now:2_000_000_000_000});
  assert.equal(report.source.interval,'5m');
  assert.equal(report.source.candleCount,180);
});

test('weekly candles align to UTC Monday boundaries rather than arbitrary seven-day offsets',()=>{
  const candles:VariantCandle[]=[];
  let price=100;
  const monday=Date.UTC(2000,0,3);
  for(let i=0;i<180;i++){
    const openTime=monday+i*7*86_400_000;
    const closeTime=openTime+7*86_400_000-1;
    const open=price,close=open+0.2;
    candles.push({openTime,closeTime,open,high:close+0.15,low:open-0.15,close,volume:100+(i%7)*3});
    price=close;
  }
  const report=runStrategyVariantWalkForward({candles,config:{...config,interval:'1w'},now:2_000_000_000_000});
  assert.equal(report.source.interval,'1w');
  const shifted=candles.map((c)=>({...c,openTime:c.openTime+86_400_000,closeTime:c.closeTime+86_400_000}));
  assert.throws(()=>runStrategyVariantWalkForward({candles:shifted,config:{...config,interval:'1w'},now:2_000_000_000_000}),/timeframe boundary mismatch/);
});

test('calendar-month candles require exact UTC month boundaries',()=>{
  const candles:VariantCandle[]=[];
  let price=100;
  for(let i=0;i<180;i++){
    const year=2000+Math.floor(i/12),month=i%12;
    const openTime=Date.UTC(year,month,1);
    const closeTime=Date.UTC(year,month+1,1)-1;
    const open=price,close=open+0.2;
    candles.push({openTime,closeTime,open,high:close+0.15,low:open-0.15,close,volume:100+(i%7)*3});
    price=close;
  }
  const report=runStrategyVariantWalkForward({candles,config:{...config,interval:'1M'},now:2_000_000_000_000});
  assert.equal(report.source.interval,'1M');
  assert.equal(report.source.candleCount,180);
});
test('invalid, gapped and future candles are rejected before any variant can rank', () => {
  const gap = risingCandles();
  gap[100] = { ...gap[100], openTime: gap[100].openTime + 1 };
  assert.throws(() => runStrategyVariantWalkForward({ candles: gap, config, now: 2_000_000_000_000 }), /gap or overlap/);

  const malformed = risingCandles();
  malformed[120] = { ...malformed[120], high: malformed[120].low - 1 };
  assert.throws(() => runStrategyVariantWalkForward({ candles: malformed, config, now: 2_000_000_000_000 }), /Malformed/);

  const future = risingCandles();
  assert.throws(() => runStrategyVariantWalkForward({ candles: future, config, now: future[800].closeTime }), /Malformed/);
});

test('costs, horizon, validation floor and partition ratios are strictly validated', () => {
  const candles = risingCandles();
  assert.throws(() => runStrategyVariantWalkForward({
    candles, config: { ...config, feeBpsPerSide: -1 }, now: 2_000_000_000_000,
  }), /cost or risk/);
  assert.throws(() => runStrategyVariantWalkForward({
    candles, config: { ...config, horizonBars: 1 }, now: 2_000_000_000_000,
  }), /Horizon/);
  assert.throws(() => runStrategyVariantWalkForward({
    candles, config: { ...config, minimumValidationSamples: 10 }, now: 2_000_000_000_000,
  }), /Horizon or validation/);
  assert.throws(() => runStrategyVariantWalkForward({
    candles, config: { ...config, trainRatio: 0.8, validationRatio: 0.3, testRatio: -0.1 },
    now: 2_000_000_000_000,
  }), /ratios/);
});

test('linear-time rolling extrema exactly match the naive window calculation', () => {
  const candles = risingCandles(257).map((candle, index) => ({
    ...candle,
    high: candle.high + Math.sin(index * 1.7) * 3,
    low: candle.low - Math.cos(index * 0.9) * 2,
  }));
  for (const period of [1, 2, 8, 21, 34, 55]) {
    for (const field of ['high', 'low'] as const) {
      const actual = buildRollingExtrema(candles, period, field);
      for (let end = 0; end < candles.length; end++) {
        if (end < period - 1) {
          assert.ok(Number.isNaN(actual[end]));
          continue;
        }
        const start = end - period + 1;
        const window = candles.slice(start, end + 1).map(candle => candle[field]);
        const expected = field === 'high' ? Math.max(...window) : Math.min(...window);
        assert.equal(actual[end], expected, `${field} mismatch at index ${end}, period ${period}`);
      }
    }
  }
});
