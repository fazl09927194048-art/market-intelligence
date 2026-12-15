import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { loadStoredFuturesDepthBook, persistFuturesDepthHeartbeat } from '@/lib/dro-futures-depth-store';
import { verifyLiquidationBatchSignature } from '@/lib/historical-futures-liquidations';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning write token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'futures-depth-ingest', 12);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Futures depth heartbeat rate limit reached.' },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 512_000)) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Futures depth storage is unavailable.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 512_000) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!verifyLiquidationBatchSignature(raw, request.headers.get('x-dro-signature'), process.env.DRO_LIQUIDATION_INGEST_SECRET)) {
    return NextResponse.json(
      { ok: false, error: 'Futures depth signature is invalid or not configured.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  try {
    const body: unknown = JSON.parse(raw);
    const result = await persistFuturesDepthHeartbeat(body);
    if (!result.configured) return NextResponse.json({ ok: false, error: 'Futures depth storage is unavailable.' }, { status: 503 });
    return NextResponse.json({
      ok: true, storage: 'DATABASE', booksPersisted: result.booksPersisted,
      source: 'BINANCE_USDM_DIFF_DEPTH', synchronizedOnly: true, liveOrdersCreated: false,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof SyntaxError ? 'Malformed JSON request body.' :
        error instanceof Error ? error.message : 'Futures depth heartbeat rejected safely.' },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}


/** Authenticated read-only diagnostics; this endpoint never authorizes or creates orders. */
export async function GET(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning access token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'futures-depth-health-read', 30);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Futures depth health read rate limit reached.' },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  const symbol = new URL(request.url).searchParams.get('symbol') || '';
  try {
    const health = await loadStoredFuturesDepthBook({ symbol });
    return NextResponse.json({
      ok: true, source: 'PERSISTED_BINANCE_USDM_DEPTH',
      health, liveOrdersCreated: false,
      interpretation: {
        healthy: health.healthy,
        synchronized: health.status === 'synchronized',
        staleOrMissingDataIsNotNeutral: true,
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'Futures depth health lookup failed safely.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
