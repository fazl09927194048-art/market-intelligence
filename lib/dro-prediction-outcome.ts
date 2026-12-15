export type PredictionPathCandle = {
  openTime: number;
  closeTime: number;
  high: number;
  low: number;
  close: number;
};

export type PredictionPathResult = {
  outcome: 'WIN' | 'LOSS' | 'NEUTRAL';
  actualDirection: string;
};

/**
 * Evaluates first-touch outcomes from ordered, closed USD-M Futures candles.
 * If TP and SL both fall inside one OHLC candle, ordering is unknowable and
 * the result is conservatively NEUTRAL rather than inventing an execution path.
 */
export function evaluatePredictionCandlePath(input: {
  candles: PredictionPathCandle[];
  direction: string;
  entry: number;
  target: number | null;
  stopLoss: number | null;
}): PredictionPathResult | null {
  const direction = input.direction.toUpperCase();
  const entry = Number(input.entry);
  if ((direction !== 'LONG' && direction !== 'SHORT') || !Number.isFinite(entry) || entry <= 0 ||
      !Array.isArray(input.candles) || input.candles.length === 0) return null;
  const target = input.target === null ? null : Number(input.target);
  const stop = input.stopLoss === null ? null : Number(input.stopLoss);
  if ((target !== null && (!Number.isFinite(target) || target <= 0)) ||
      (stop !== null && (!Number.isFinite(stop) || stop <= 0))) return null;

  // Reject malformed plans: a reversed TP/SL would otherwise create false
  // first-touch wins/losses and poison the learning dataset.
  if (direction === 'LONG' && ((target !== null && target <= entry) || (stop !== null && stop >= entry))) return null;
  if (direction === 'SHORT' && ((target !== null && target >= entry) || (stop !== null && stop <= entry))) return null;

  for (let i = 0; i < input.candles.length; i++) {
    const candle = input.candles[i];
    if (![candle.openTime, candle.closeTime, candle.high, candle.low, candle.close].every(Number.isFinite) ||
        candle.closeTime <= candle.openTime || candle.low <= 0 || candle.high < candle.low ||
        candle.close <= 0 || candle.close < candle.low || candle.close > candle.high ||
        (i > 0 && candle.openTime !== input.candles[i - 1].closeTime + 1)) return null;

    const targetHit = target !== null && (direction === 'LONG' ? candle.high >= target : candle.low <= target);
    const stopHit = stop !== null && (direction === 'LONG' ? candle.low <= stop : candle.high >= stop);
    if (targetHit && stopHit) return { outcome: 'NEUTRAL', actualDirection: 'AMBIGUOUS' };
    if (targetHit) return { outcome: 'WIN', actualDirection: direction };
    if (stopHit) return { outcome: 'LOSS', actualDirection: direction === 'LONG' ? 'SHORT' : 'LONG' };
  }

  const last = input.candles[input.candles.length - 1];
  const changePct = ((last.close - entry) / entry) * 100;
  if (!Number.isFinite(changePct) || Math.abs(changePct) < 0.1) {
    return { outcome: 'NEUTRAL', actualDirection: 'NEUTRAL' };
  }
  const actualDirection = changePct > 0 ? 'LONG' : 'SHORT';
  return { outcome: actualDirection === direction ? 'WIN' : 'LOSS', actualDirection };
}
