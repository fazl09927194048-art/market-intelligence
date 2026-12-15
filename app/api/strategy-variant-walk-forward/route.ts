import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { loadStoredHistoricalFuturesCandles } from '@/lib/historical-futures-data';
import { loadStoredHistoricalFuturesFunding } from '@/lib/historical-futures-funding';
import { runStrategyVariantMultiWindowResearch, runStrategyVariantWalkForward } from '@/lib/dro-cognitive-core/strategy-variant-walk-forward';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'strategy-variant-walk-forward', 2);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Variant walk-forward rate limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 4_096)) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Persistent historical Futures storage is required. Configure DATABASE_URL and ingest history first.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4_096) return NextResponse.json(
      { ok: false, error: 'Request body is too large.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } },
    );
    const body = JSON.parse(raw) as { symbol?: unknown; interval?: unknown; limit?: unknown; horizonBars?: unknown; multiWindow?: unknown; windowSizeCandles?: unknown; maximumWindows?: unknown };
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json(
      { ok: false, error: 'A JSON object is required.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    const symbol = String(body.symbol ?? 'BTCUSDT').trim().toUpperCase();
    const interval = String(body.interval ?? '15m');
    const limit = Number(body.limit ?? 5_000);
    const horizonBars = Number(body.horizonBars ?? 12);
    const multiWindow = body.multiWindow === true;
    const windowSizeCandles = Number(body.windowSizeCandles ?? 600);
    const maximumWindows = Number(body.maximumWindows ?? 4);
    if (multiWindow && (!Number.isSafeInteger(windowSizeCandles) || windowSizeCandles < 600 || windowSizeCandles > 5_000 ||
        !Number.isSafeInteger(maximumWindows) || maximumWindows < 2 || maximumWindows > 4)) return NextResponse.json(
      { ok: false, error: 'Multi-window research requires windowSizeCandles 600..5000 and maximumWindows 2..4.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    if (!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json(
      { ok: false, error: 'Invalid Futures symbol.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    if (!INTERVALS.has(interval)) return NextResponse.json(
      { ok: false, error: 'Unsupported Futures interval.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    if (!Number.isSafeInteger(limit) || limit < 180 || limit > 10_000) return NextResponse.json(
      { ok: false, error: 'Limit must be an integer between 180 and 10000 candles.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    if (!Number.isSafeInteger(horizonBars) || horizonBars < 2 || horizonBars > 100) return NextResponse.json(
      { ok: false, error: 'horizonBars must be an integer between 2 and 100.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );

    const now = Date.now();
    const stored = await loadStoredHistoricalFuturesCandles({ symbol, interval, limit, now });
    if (!stored.configured) return NextResponse.json(
      { ok: false, error: 'Historical Futures database is unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
    if (stored.candles.length < (multiWindow ? windowSizeCandles * 2 : 180)) return NextResponse.json(
      { ok: false, error: multiWindow ? 'Not enough persisted, fully closed Futures candles for two complete research windows.' : 'At least 180 persisted, fully closed Futures candles are required.', receivedCandles: stored.candles.length },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    );
    const candles = stored.candles.map(({ quoteVolume: _quoteVolume, trades: _trades,
      takerBuyBaseVolume: _takerBuyBaseVolume, takerBuyQuoteVolume: _takerBuyQuoteVolume, ...candle }) => candle);
    const funding = await loadStoredHistoricalFuturesFunding({
      symbol,
      startTime: candles[0].openTime,
      endTime: candles[candles.length - 1].closeTime,
    });
    const researchConfig = {
      sourceId: 'binance-usdm-futures',
      symbol,
      interval,
      horizonBars,
      minimumValidationSamples: 30,
      feeBpsPerSide: 5,
      slippageBpsPerSide: 2,
      fundingEvents: funding.events,
      fundingCoverage: funding.coverage,
    };
    const multiWindowReport = multiWindow ? runStrategyVariantMultiWindowResearch({
      candles,
      now,
      config: researchConfig,
      windowSizeCandles,
      maximumWindows,
      minimumQualifiedWindows: 2,
    }) : null;
    // Avoid running the full-history 512-variant pass when the caller requested
    // disjoint multi-window research; each window already runs its own evaluator.
    const report = multiWindow ? null : runStrategyVariantWalkForward({
      candles,
      now,
      config: researchConfig,
    });
    return NextResponse.json({
      ok: true,
      report,
      multiWindowReport,
      sourceHealth: { 'Persisted Binance USD-M Futures OHLCV': 'healthy' },
      liveOrdersCreated: false,
      selectionEnabled: false,
      selectionBlockedReason: multiWindow
        ? 'MULTI_WINDOW_RESEARCH_ONLY'
        : report?.funding.coverageComplete
          ? 'INDEPENDENT_TEST_REVIEW_AND_EXECUTION_GOVERNANCE_REQUIRED'
          : 'HISTORICAL_FUNDING_COVERAGE_INCOMPLETE',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const malformedJson = error instanceof SyntaxError;
    return NextResponse.json(
      { ok: false, error: malformedJson ? 'Malformed JSON request body.' :
        error instanceof Error ? error.message : 'Variant walk-forward evaluation failed safely. No exchange order was submitted.' },
      { status: malformedJson ? 400 : 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
