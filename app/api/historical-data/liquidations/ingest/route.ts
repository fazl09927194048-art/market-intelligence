import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import {
  parseBinanceLiquidationBatch,
  persistHistoricalLiquidationEvents,
  verifyLiquidationBatchSignature,
} from '@/lib/historical-futures-liquidations';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'historical-futures-liquidations-ingest', 10);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Liquidation ingestion rate limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 256_000)) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Historical liquidation storage is unavailable because DATABASE_URL is not configured.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 256_000) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!verifyLiquidationBatchSignature(raw, request.headers.get('x-dro-signature'), process.env.DRO_LIQUIDATION_INGEST_SECRET)) {
    return NextResponse.json(
      { ok: false, error: 'Liquidation collector signature is invalid or DRO_LIQUIDATION_INGEST_SECRET is not configured.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  try {
    const body: unknown = JSON.parse(raw);
    const events = parseBinanceLiquidationBatch(body);
    const storage = await persistHistoricalLiquidationEvents(events);
    return NextResponse.json({
      ok: true,
      source: { id: 'binance-usdm-force-order-websocket', version: 'binance-usdm-force-order-stream-v1', marketType: 'FUTURES' },
      receivedEvents: events.length,
      insertedOrUpdatedEvents: storage.persisted,
      storage: storage.configured ? 'DATABASE' : 'UNAVAILABLE',
      coverage: 'STREAM_CAPTURE_ONLY_NOT_COMPLETE_HISTORICAL_COVERAGE',
      caveat: 'Binance forceOrder is a throttled real-time snapshot stream, not a complete historical liquidation tape.',
      liveOrdersCreated: false,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const malformedJson = error instanceof SyntaxError;
    return NextResponse.json(
      { ok: false, error: malformedJson ? 'Malformed JSON request body.' :
        error instanceof Error ? error.message : 'Liquidation ingestion failed safely.' },
      { status: malformedJson ? 400 : 422, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
