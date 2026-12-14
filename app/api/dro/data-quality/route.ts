import { NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/request-guard';
import { buildDerivativesPressureSnapshot } from '@/lib/dro-cognitive-core/derivatives-pressure-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Read-only, aggregate market-data quality view.
 * Deliberately excludes raw exchange payloads, credentials and execution controls.
 */
export async function GET(request: Request) {
  const guard = consumeRateLimit(request, 'dro-data-quality-read', 12);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Data quality refresh limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Persisted market evidence is not configured.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );

  const url = new URL(request.url);
  const symbol = (url.searchParams.get('symbol') || 'BTCUSDT').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json(
    { ok: false, error: 'A valid Futures symbol is required.' },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );

  try {
    const snapshot = await buildDerivativesPressureSnapshot({ symbol });
    return NextResponse.json({
      ok: true,
      symbol,
      generatedAt: snapshot.generatedAt,
      sourceHealth: snapshot.sourceHealth,
      coverage: snapshot.coverage,
      evidenceObservations: snapshot.evidenceObservations,
      warnings: snapshot.warnings,
      liquidationCoverage: 'THROTTLED_SNAPSHOTS_NOT_COMPLETE_HISTORY',
      execution: { directionalApproval: false, liveOrdersCreated: false },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Data quality snapshot failed safely; treat evidence as unavailable.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
