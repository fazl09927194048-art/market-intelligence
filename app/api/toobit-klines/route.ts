import { consumeRateLimit } from '@/lib/request-guard';
import { validateToobitKlineRows } from '@/lib/market-feed-validation';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const INTERVALS: Record<string, number> = {
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
  '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000,
  '6h': 21_600_000, '8h': 28_800_000, '12h': 43_200_000, '1d': 86_400_000,
  '3d': 259_200_000, '1w': 604_800_000, '1M': 2_592_000_000,
};

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'toobit-klines', 90);
  if (!rate.allowed) return NextResponse.json(
    { error: 'Too many requests.' },
    { status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' } },
  );

  const symbol = (request.nextUrl.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const interval = request.nextUrl.searchParams.get('interval') || '15m';
  if (!/^[A-Z0-9-]{2,32}$/.test(symbol) || !INTERVALS[interval]) {
    return NextResponse.json({ error: 'Invalid symbol or interval.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const rawLimit = Number(request.nextUrl.searchParams.get('limit') || 180);
  const limit = Math.min(500, Math.max(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 180));
  const end = Date.now();
  const start = end - INTERVALS[interval] * limit;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const url = 'https://api.toobit.com/quote/v1/klines?' + new URLSearchParams({
      symbol, interval, startTime: String(start), endTime: String(end), limit: String(limit),
    });
    const response = await fetch(url, {
      signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Toobit candle provider returned HTTP ' + response.status + '.');

    const raw: unknown = await response.json();
    const validated = validateToobitKlineRows(raw, interval);
    if (!validated.candles.length) return NextResponse.json(
      { error: 'No valid Toobit candles.', dataValid: false, rejectedRows: validated.rejected },
      { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Data-Quality': 'invalid' } },
    );

    const marketType = symbol.includes('-SWAP-') ? 'FUTURES' : 'SPOT';
    return NextResponse.json({
      symbol, interval, candles: validated.candles, source: 'Toobit', marketType,
      fetchedAt: new Date().toISOString(), dataValid: true, rejectedRows: validated.rejected,
    }, {
      headers: {
        'Cache-Control': 'no-store',
        'X-Data-Quality': validated.rejected ? 'partial' : 'valid',
      },
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Toobit candles unavailable.',
      dataValid: false,
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    clearTimeout(timer);
  }
}
