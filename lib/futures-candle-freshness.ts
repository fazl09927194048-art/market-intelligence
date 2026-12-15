export type CandleFreshness = { fresh: boolean; ageMs: number; maxAgeMs: number; reason: string | null };

const INTERVAL_MS: Record<string, number> = {
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
  '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000,
  '4h': 14_400_000, '6h': 21_600_000, '8h': 28_800_000,
  '12h': 43_200_000, '1d': 86_400_000, '3d': 259_200_000,
  '1w': 604_800_000, '1M': 2_592_000_000,
};

/**
 * Validate the timestamp of the newest Futures candle independently of HTTP success.
 * Binance may return a successful but old candle series; that must never authorize a trade.
 */
export function assessFuturesCandleFreshness(
  candles: Array<{ openTime: number; closeTime: number }>,
  interval: string,
  now = Date.now(),
): CandleFreshness {
  const intervalMs = INTERVAL_MS[interval];
  if (!Number.isFinite(now) || now <= 0 || !intervalMs || !Array.isArray(candles) || candles.length === 0) {
    return { fresh: false, ageMs: Number.POSITIVE_INFINITY, maxAgeMs: intervalMs ?? 0, reason: 'Futures candle timestamp or interval is unavailable.' };
  }
  const latest = candles[candles.length - 1];
  if (!latest || !Number.isSafeInteger(latest.openTime) || !Number.isSafeInteger(latest.closeTime) ||
      latest.openTime < 0 || latest.closeTime <= latest.openTime || latest.openTime > now + 30_000) {
    return { fresh: false, ageMs: Number.POSITIVE_INFINITY, maxAgeMs: intervalMs + 30_000, reason: 'Latest Futures candle has an invalid or future timestamp.' };
  }
  const ageMs = Math.max(0, now - latest.openTime);
  const maxAgeMs = intervalMs + 30_000;
  const fresh = ageMs <= maxAgeMs;
  return {
    fresh, ageMs, maxAgeMs,
    reason: fresh ? null : 'Latest Futures candle is older than one interval plus clock-skew allowance.',
  };
}
