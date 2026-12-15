import { NextRequest, NextResponse } from 'next/server';
import { evaluateDuePredictions } from '@/lib/dro-learning-db';
import { fetchHistoricalFuturesCandles, futuresIntervalMs } from '@/lib/historical-futures-data';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

function allowed(request: NextRequest) {
  const configured = process.env.DRO_EVALUATION_SECRET;
  return Boolean(configured && request.headers.get('x-dro-evaluation-secret') === configured);
}

function alignedStart(timestamp: number, interval: string, duration: number) {
  if (interval === '1M') {
    const date = new Date(timestamp);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  if (interval === '1w') return Math.floor((timestamp + 3 * 86_400_000) / duration) * duration - 3 * 86_400_000;
  return Math.floor(timestamp / duration) * duration;
}

export async function POST(request: NextRequest) {
  const rate = consumeRateLimit(request, 'dro-evaluate', 6);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, {
    status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
  });
  if (!allowed(request)) {
    return NextResponse.json(
      { ok: false, error: 'Evaluation endpoint is not configured for external execution.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const result = await evaluateDuePredictions(async row => {
    const direction = String(row.direction).toUpperCase();
    const entry = row.entry === null ? null : Number(row.entry);
    if ((direction !== 'LONG' && direction !== 'SHORT') || entry === null || !Number.isFinite(entry) || entry <= 0) {
      return { outcome: 'NEUTRAL', actualDirection: 'NO TRADE' };
    }

    const createdAt = Date.parse(row.createdAt);
    const duration = futuresIntervalMs(row.interval);
    const horizonMinutes = Number(row.horizonMinutes);
    if (!Number.isFinite(createdAt) || duration === null || !Number.isFinite(horizonMinutes) || horizonMinutes <= 0) return null;
    const horizonEnd = createdAt + horizonMinutes * 60_000;
    const now = Date.now();
    if (!Number.isFinite(horizonEnd) || horizonEnd > now) return null;

    const startTime = alignedStart(createdAt, row.interval, duration);
    const endTime = Math.min(horizonEnd - 1, now - 1);
    if (endTime < startTime) return null;

    const history = await fetchHistoricalFuturesCandles({
      symbol: row.symbol,
      interval: row.interval,
      startTime,
      endTime,
      now,
    });
    const candles = history.candles.filter(candle =>
      candle.openTime >= createdAt && candle.closeTime <= horizonEnd,
    );
    if (!candles.length) return null;
    for (let i = 1; i < candles.length; i++) {
      if (candles[i].openTime !== candles[i - 1].closeTime + 1) return null;
    }
    const last = candles[candles.length - 1];
    if (last.closeTime < horizonEnd - duration - 1_000) return null;

    const target = row.target === null ? null : Number(row.target);
    const stop = row.stopLoss === null ? null : Number(row.stopLoss);
    for (const candle of candles) {
      const targetHit = target !== null && Number.isFinite(target) &&
        (direction === 'LONG' ? candle.high >= target : candle.low <= target);
      const stopHit = stop !== null && Number.isFinite(stop) &&
        (direction === 'LONG' ? candle.low <= stop : candle.high >= stop);
      // OHLC cannot reveal which level was hit first when both are inside one candle.
      if (targetHit && stopHit) return { outcome: 'NEUTRAL', actualDirection: 'AMBIGUOUS' };
      if (targetHit) return { outcome: 'WIN', actualDirection: direction };
      if (stopHit) return { outcome: 'LOSS', actualDirection: direction === 'LONG' ? 'SHORT' : 'LONG' };
    }

    const changePct = ((last.close - entry) / entry) * 100;
    if (!Number.isFinite(changePct) || Math.abs(changePct) < 0.1) {
      return { outcome: 'NEUTRAL', actualDirection: 'NEUTRAL' };
    }
    const actualDirection = changePct > 0 ? 'LONG' : 'SHORT';
    return { outcome: actualDirection === direction ? 'WIN' : 'LOSS', actualDirection };
  }, 10);

  return NextResponse.json(
    { ok: true, service: 'DRO Evaluation Engine', result, evaluationBasis: 'CLOSED_USDM_FUTURES_CANDLES_AFTER_FULL_HORIZON' },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
