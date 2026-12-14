import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { FUTURES_SOURCE_ID, loadStoredHistoricalFuturesCandles } from '@/lib/historical-futures-data';
import { executeStrategyTournament } from '@/lib/strategy-tournament-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'strategy-tournament', 3);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Tournament rate limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 8_192)) return NextResponse.json({ ok: false, error: 'Request body is too large.' }, { status: 413 });

  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > 8_192) return NextResponse.json({ ok: false, error: 'Request body is too large.' }, { status: 413 });
    const body = JSON.parse(rawBody) as { symbol?: unknown; interval?: unknown; limit?: unknown };
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ ok: false, error: 'A JSON object is required.' }, { status: 400 });
    const symbol = String(body.symbol ?? 'BTCUSDT').trim().toUpperCase();
    const interval = String(body.interval ?? '15m');
    const limit = Number(body.limit ?? 5_000);
    if (!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json({ ok: false, error: 'Invalid symbol.' }, { status: 400 });
    if (!INTERVALS.has(interval)) return NextResponse.json({ ok: false, error: 'Unsupported Futures interval.' }, { status: 400 });
    if (!Number.isInteger(limit) || limit < 120 || limit > 10_000) return NextResponse.json({ ok: false, error: 'Limit must be an integer between 120 and 10000.' }, { status: 400 });
    if (!process.env.DATABASE_URL) return NextResponse.json(
      { ok: false, error: 'Persistent historical Futures storage is required. Configure DATABASE_URL and ingest history first.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );

    const now = Date.now();
    const stored = await loadStoredHistoricalFuturesCandles({ symbol, interval, limit, now });
    if (!stored.configured) return NextResponse.json(
      { ok: false, error: 'Historical Futures database is unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
    if (stored.candles.length < 120) return NextResponse.json(
      { ok: false, error: 'At least 120 persisted, fully closed Futures candles are required. Run historical ingestion first.', receivedCandles: stored.candles.length },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    );
    const candles = stored.candles.map(({ quoteVolume: _quoteVolume, trades: _trades, takerBuyBaseVolume: _takerBuyBaseVolume, takerBuyQuoteVolume: _takerBuyQuoteVolume, ...candle }) => candle);
    const result = await executeStrategyTournament({
      candles,
      now,
      ingestOutcomes: false,
      config: {
        sourceId: FUTURES_SOURCE_ID,
        symbol,
        interval,
        minimumValidationSamples: 30,
        feeBpsPerSide: 5,
        slippageBpsPerSide: 2,
        horizonBars: 12,
        minimumEvidenceCoveragePct: 70,
      },
    });
    const compactResults = result.report.results.map(({ trades, ...row }) => ({
      ...row,
      selectionScore: null,
      selectionBlockedReason: 'HISTORICAL_FUNDING_COSTS_NOT_INCLUDED',
      tradeCount: trades.length,
      validationTrades: trades.filter(trade => trade.split === 'VALIDATION').length,
      testTrades: trades.filter(trade => trade.split === 'TEST').length,
    }));
    return NextResponse.json({
      ok: true,
      report: { ...result.report, results: compactResults },
      ingestion: result.ingestion,
      sourceHealth: { 'Persisted Binance USD-M Futures OHLCV': 'healthy' },
      warnings: [...result.report.warnings, 'Historical Futures funding payments are not included. Selection scores are suppressed and outcomes are not written to strategy learning memory until the funding-cost model is complete.'],
      liveOrdersCreated: false,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const malformedJson = error instanceof SyntaxError;
    return NextResponse.json(
      { ok: false, error: malformedJson ? 'Malformed JSON request body.' : 'Historical tournament could not complete. No exchange order was submitted.' },
      { status: malformedJson ? 400 : 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
