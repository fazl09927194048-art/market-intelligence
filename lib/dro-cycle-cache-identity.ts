import { createHash } from 'node:crypto';

/**
 * Hashes normalized browser-chart context for DRO's short-lived cycle cache.
 * Different observed prices, extraction quality, or observation timestamps
 * must never share a cached cycle merely because symbol/timeframe match.
 */
export function buildChartContextCacheKey(chartContext: unknown): string {
  return createHash('sha256').update(JSON.stringify(chartContext) ?? 'undefined').digest('hex');
}
