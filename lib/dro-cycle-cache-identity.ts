import { createHash } from 'node:crypto';

type ChartCacheContext = {
  source?: unknown;
  symbol?: unknown;
  interval?: unknown;
  pagePrice?: unknown;
  extraction?: unknown;
  quality?: unknown;
  ageMs?: unknown;
};

/**
 * Hashes only chart-context fields that can affect analysis warnings or the
 * observed market context. Exact timestamps/age jitter are excluded; the
 * stale-age threshold is retained so stale and fresh contexts never collide.
 */
export function buildChartContextCacheKey(chartContext: ChartCacheContext): string {
  const identity = {
    source: chartContext.source ?? null,
    symbol: chartContext.symbol ?? null,
    interval: chartContext.interval ?? null,
    pagePrice: chartContext.pagePrice ?? null,
    extraction: chartContext.extraction ?? null,
    quality: chartContext.quality ?? null,
    stale: typeof chartContext.ageMs === 'number' && chartContext.ageMs > 120_000,
  };
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
