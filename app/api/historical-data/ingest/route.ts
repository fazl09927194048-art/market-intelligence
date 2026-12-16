import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { fetchHistoricalFuturesCandles, persistHistoricalFuturesCandles } from '@/lib/historical-futures-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'historical-futures-ingest', 2);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Historical ingestion rate limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 4_096)) return NextResponse.json({ ok: false, error: 'Request body is too large.' }, { status: 413 });
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Historical storage is unavailable because DATABASE_URL is not configured.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4_096) return NextResponse.json({ ok: false, error: 'Request body is too large.' }, { status: 413 });
    const body = JSON.parse(raw) as { symbol?: unknown; interval?: unknown; startTime?: unknown; endTime?: unknown };
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ ok: false, error: 'A JSON object is required.' }, { status: 400 });
    if (typeof body.symbol !== 'string' || typeof body.interval !== 'string' ||
        typeof body.startTime !== 'number' || typeof body.endTime !== 'number') {
      return NextResponse.json({ ok: false, error: 'symbol, interval, startTime and endTime are required.' }, { status: 400 });
    }

    const result = await fetchHistoricalFuturesCandles({
      symbol: body.symbol,
      interval: body.interval,
      startTime: body.startTime,
      endTime: body.endTime,
    });
    if (result.candles.length === 0) return NextResponse.json(
      { ok: false, error: 'No fully closed Futures candles were returned for this window.', sourceId: result.sourceId },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
    const storage = await persistHistoricalFuturesCandles({
      symbol: result.symbol,
      interval: result.interval,
      candles: result.candles,
    });
    return NextResponse.json({
      ok: true,
      source: { id: result.sourceId, version: result.sourceVersion, marketType: 'FUTURES' },
      symbol: result.symbol,
      interval: result.interval,
      requested: { startTime: result.candles[0].openTime, endTime: result.candles[result.candles.length - 1].closeTime },
      receivedCandles: result.candles.length,
      insertedOrUpdatedCandles: storage.persisted,
      storage: storage.configured ? 'DATABASE' : 'UNAVAILABLE',
      contiguous: true,
      liveOrdersCreated: false,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const malformedJson = error instanceof SyntaxError;
    return NextResponse.json(
      { ok: false, error: malformedJson ? 'Malformed JSON request body.' : error instanceof Error ? error.message : 'Historical Futures ingestion failed safely.' },
      { status: malformedJson ? 400 : 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
