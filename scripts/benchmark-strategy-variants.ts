import { performance } from 'node:perf_hooks';
import { runStrategyVariantWalkForward, type VariantCandle } from '../lib/dro-cognitive-core/strategy-variant-walk-forward';

function makeCandles(count: number): VariantCandle[] {
  const rows: VariantCandle[] = [];
  let close = 50_000;
  const start = Date.UTC(2020, 0, 1);
  for (let i = 0; i < count; i++) {
    const open = close;
    const drift = Math.sin(i / 17) * 8 + Math.cos(i / 43) * 3 + 0.15;
    close = Math.max(1, open + drift);
    rows.push({
      openTime: start + i * 60_000,
      closeTime: start + (i + 1) * 60_000 - 1,
      open,
      high: Math.max(open, close) + 2,
      low: Math.min(open, close) - 2,
      close,
      volume: 100 + (i % 31) * 2,
    });
  }
  return rows;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

const sizes = [600, 1_200, 5_000];
const results = [];
for (const candleCount of sizes) {
  const candles = makeCandles(candleCount);
  const config = {
    sourceId: `dro-perf-benchmark-${candleCount}`,
    symbol: 'BTCUSDT',
    interval: '1m',
    horizonBars: 8,
    minimumValidationSamples: 30,
    fundingCoverage: [{ startTime: candles[0].openTime, endTime: candles[candles.length - 1].closeTime }],
  };
  // One warm-up, then three measured runs. No timing threshold is enforced in CI:
  // host load varies; this emits comparable local/CI measurements instead.
  runStrategyVariantWalkForward({ candles, config, now: Date.UTC(2030, 0, 1) });
  const durations: number[] = [];
  let heapDeltaBytes = 0;
  for (let sample = 0; sample < 3; sample++) {
    const heapBefore = process.memoryUsage().heapUsed;
    const start = performance.now();
    const report = runStrategyVariantWalkForward({ candles, config, now: Date.UTC(2030, 0, 1) });
    durations.push(performance.now() - start);
    heapDeltaBytes = Math.max(heapDeltaBytes, process.memoryUsage().heapUsed - heapBefore);
    if (report.results.length !== 512 || report.selected !== null) {
      throw new Error(`Unexpected evaluator contract for ${candleCount} candles.`);
    }
  }
  results.push({
    candleCount,
    variants: 512,
    samples: durations.length,
    medianMs: Number(percentile(durations, 0.5).toFixed(2)),
    p95Ms: Number(percentile(durations, 0.95).toFixed(2)),
    maxObservedHeapDeltaBytes: Math.max(0, heapDeltaBytes),
  });
}
process.stdout.write(JSON.stringify({
  benchmark: 'dro-strategy-variant-walk-forward-v1',
  runtime: process.version,
  note: 'Synthetic deterministic OHLCV; timings are diagnostics, not trading-performance evidence.',
  results,
}, null, 2) + '\\n');
