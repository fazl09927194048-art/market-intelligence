import { NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { executeStrategyTournament } from '@/lib/strategy-tournament-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
function intervalMs(interval: string) {
  const match = interval.match(/^(\d+)(m|h|d|w|M)$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  return amount * (unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : unit === 'w' ? 604_800_000 : 2_592_000_000);
}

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
    const limit = Number(body.limit ?? 500);
    if (!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json({ ok: false, error: 'Invalid symbol.' }, { status: 400 });
    if (!INTERVALS.has(interval)) return NextResponse.json({ ok: false, error: 'Unsupported Futures interval.' }, { status: 400 });
    if (!Number.isInteger(limit) || limit < 120 || limit > 500) return NextResponse.json({ ok: false, error: 'Limit must be an integer between 120 and 500.' }, { status: 400 });

    const now = Date.now();
    const market = await getAdvancedMarketData(symbol, interval, limit);
    // Historical Futures evaluation never substitutes Spot candles.
    const candles = market.futures.candles.filter(candle => candle.closeTime < now);
    if (candles.length < 120) return NextResponse.json(
      { ok: false, error: 'At least 120 fully closed Binance USD-M Futures candles are required.', sourceHealth: market.sourceHealth, warnings: market.warnings },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
    const duration = intervalMs(interval);
    const latest = candles[candles.length - 1];
    if (!duration || now - latest.closeTime > duration * 3) return NextResponse.json(
      { ok: false, error: 'Futures candle history is stale; no tournament was run.', latestClosedAt: latest.closeTime, sourceHealth: market.sourceHealth },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );

    const result = await executeStrategyTournament({
      candles,
      now,
      config: {
        sourceId: 'binance-usdm-futures',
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
      tradeCount: trades.length,
      validationTrades: trades.filter(trade => trade.split === 'VALIDATION').length,
      testTrades: trades.filter(trade => trade.split === 'TEST').length,
    }));
    return NextResponse.json({
      ok: true,
      report: { ...result.report, results: compactResults },
      ingestion: result.ingestion,
      sourceHealth: market.sourceHealth,
      warnings: [...result.report.warnings, ...market.warnings],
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
