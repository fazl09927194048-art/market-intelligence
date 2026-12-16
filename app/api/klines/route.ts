import { consumeRateLimit } from '@/lib/request-guard';
import { validateFuturesKlineRows } from '@/lib/market-feed-validation';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const ALLOWED_INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'market-klines', 120);
  if (!rate.allowed) return NextResponse.json(
    { error: 'Too many requests. Please retry shortly.' },
    { status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' } },
  );

  const rawSymbol = (request.nextUrl.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(rawSymbol)) {
    return NextResponse.json({ error: 'Invalid market symbol.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const rawInterval = request.nextUrl.searchParams.get('interval') || '15m';
  if (!ALLOWED_INTERVALS.has(rawInterval)) {
    return NextResponse.json({ error: 'Unsupported Futures candle interval.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const parsedLimit = Number(request.nextUrl.searchParams.get('limit') || 200);
  const limit = Math.min(500, Math.max(50, Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 200));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(
      `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(rawSymbol)}&interval=${encodeURIComponent(rawInterval)}&limit=${limit}`,
      { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } },
    );
    if (!response.ok) throw new Error(`Futures candles provider returned HTTP ${response.status}.`);
    const rows: unknown = await response.json();
    const validated = validateFuturesKlineRows(rows, rawInterval);
    if (validated.candles.length === 0) {
      return NextResponse.json(
        { error: 'No valid Futures candles were returned.', symbol: rawSymbol, interval: rawInterval, rejectedRows: validated.rejected, dataValid: false },
        { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Data-Quality': 'invalid' } },
      );
    }
    const candles = validated.candles;
    const buyVolume = candles.reduce((sum, candle) => sum + candle.takerBuyQuoteVolume, 0);
    const totalVolume = candles.reduce((sum, candle) => sum + candle.quoteVolume, 0);
    return NextResponse.json({
      symbol: rawSymbol, interval: rawInterval, candles,
      volume: totalVolume, buyVolume, sellVolume: Math.max(0, totalVolume - buyVolume),
      source: 'Binance USD-M Futures', marketType: 'FUTURES',
      fetchedAt: new Date().toISOString(), dataValid: true,
      rejectedRows: validated.rejected,
    }, { headers: { 'Cache-Control': 'no-store', 'X-Data-Quality': validated.rejected ? 'partial' : 'valid' } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Futures candles unavailable', dataValid: false },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  } finally {
    clearTimeout(timer);
  }
}
