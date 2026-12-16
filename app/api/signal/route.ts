import { NextRequest, NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { analyzeTechnical } from '@/lib/technical';
import { buildForecast, buildSignal } from '@/lib/signal';
import { consumeRateLimit } from '@/lib/request-guard';
import { normalizeMarketQuery } from '@/lib/market-request-validation';

export const dynamic = 'force-dynamic';

// This endpoint is a public, read-only market feed; preserve extension CORS compatibility.
const RESPONSE_HEADERS = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'market-signal', 60);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please retry shortly.', dataValid: false },
      { status: 429, headers: { ...RESPONSE_HEADERS, 'Retry-After': String(rate.retryAfter) } },
    );
  }

  const parsed = normalizeMarketQuery({
    symbol: request.nextUrl.searchParams.get('symbol'),
    interval: request.nextUrl.searchParams.get('interval'),
    limit: request.nextUrl.searchParams.get('limit'),
  });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error, dataValid: false }, { status: 400, headers: RESPONSE_HEADERS });
  }

  const { symbol, interval, limit } = parsed.value;
  try {
    const data = await getAdvancedMarketData(symbol, interval, limit);
    // Signals and forecasts must use one coherent USD-M Futures dataset.
    // Spot remains a separately labelled reference and is never substituted here.
    const candles = data.futures.candles;
    const technical = analyzeTechnical(candles, data.futures.orderBook.bids, data.futures.orderBook.asks);
    const signal = buildSignal(data, technical);
    const forecast = buildForecast(data, technical);
    const validPrice = typeof data.futures.price === 'number' &&
      Number.isFinite(data.futures.price) && data.futures.price > 0;
    const dataValid = validPrice && candles.length >= 50 &&
      data.sourceHealth['Binance Futures Price'] === 'healthy' &&
      data.sourceHealth['Binance Futures OHLCV'] === 'healthy' &&
      signal.dataFresh;

    return NextResponse.json({
      symbol,
      interval,
      signal,
      forecast,
      technical,
      market: {
        spotPrice: data.spot.price,
        futuresPrice: data.futures.price,
        fundingRate: data.futures.fundingRate,
        openInterest: data.futures.openInterest,
      },
      sourceHealth: data.sourceHealth,
      marketDataMode: 'FUTURES_ONLY_FOR_SIGNALS',
      warnings: [...data.warnings, ...technical.warnings],
      dataValid,
      fetchedAt: data.fetchedAt,
    }, {
      status: dataValid ? 200 : 503,
      headers: { ...RESPONSE_HEADERS, 'X-Market-Data-Mode': 'futures-only', 'X-Data-Valid': String(dataValid) },
    });
  } catch {
    return NextResponse.json({
      symbol,
      interval,
      dataValid: false,
      signal: { signal: 'NO TRADE', score: 0, confidence: 0, entry: null, stopLoss: null, takeProfits: [], riskReward: null, dataFresh: false },
      error: 'Futures signal service is temporarily unavailable.',
    }, { status: 503, headers: RESPONSE_HEADERS });
  }
}
