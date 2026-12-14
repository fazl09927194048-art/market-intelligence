import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import {
  persistLiquidationCollectorHeartbeat,
  verifyCollectorHeartbeatSignature,
} from '@/lib/dro-liquidation-collector-health';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'historical-futures-liquidations-health', 3);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Collector heartbeat rate limit reached.' },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 32_000)) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Collector health storage is unavailable.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 32_000) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!verifyCollectorHeartbeatSignature(raw, request.headers.get('x-dro-signature'), process.env.DRO_LIQUIDATION_INGEST_SECRET)) {
    return NextResponse.json(
      { ok: false, error: 'Collector heartbeat signature is invalid or not configured.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  try {
    const body: unknown = JSON.parse(raw);
    const result = await persistLiquidationCollectorHeartbeat(body);
    if (!result.configured) return NextResponse.json({ ok: false, error: 'Collector health storage is unavailable.' }, { status: 503 });
    return NextResponse.json({ ok: true, storage: 'DATABASE', symbolsPersisted: result.symbolsPersisted }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof SyntaxError ? 'Malformed JSON request body.' :
        error instanceof Error ? error.message : 'Collector heartbeat rejected safely.' },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}


/** Authenticated diagnostic read; never returns secrets or raw event payloads. */
export async function GET(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning access token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'historical-futures-liquidations-health-read', 30);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Collector health read rate limit reached.' },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  const url = new URL(request.url);
  const symbol = (url.searchParams.get('symbol') || '').trim().toUpperCase();
  const collectorId = url.searchParams.get('collectorId') || undefined;
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) ||
      (collectorId !== undefined && !/^[a-zA-Z0-9._-]{1,80}$/.test(collectorId))) {
    return NextResponse.json(
      { ok: false, error: 'A valid symbol and optional collectorId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  try {
    const { loadStoredLiquidationCollectorHealth } = await import('@/lib/dro-liquidation-collector-health');
    const health = await loadStoredLiquidationCollectorHealth({ symbol, collectorId });
    return NextResponse.json({
      ok: true,
      source: 'PERSISTED_COLLECTOR_HEARTBEAT',
      health,
      interpretation: {
        healthy: health.healthy,
        noRecentEventMeans: 'UNKNOWN_ACTIVITY_NOT_ZERO_LIQUIDATIONS',
        liveOrdersCreated: false,
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Collector health lookup failed safely.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
