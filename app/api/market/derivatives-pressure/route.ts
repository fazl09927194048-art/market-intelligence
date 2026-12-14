import { NextResponse } from 'next/server';
import { checkLearningWriteAccess } from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { buildDerivativesPressureSnapshot } from '@/lib/dro-cognitive-core/derivatives-pressure-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const access = checkLearningWriteAccess(request);
  if (!access.allowed) return NextResponse.json(
    { ok: false, error: access.configured ? 'Unauthorized' : 'Learning access token is not configured.' },
    { status: access.configured ? 401 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
  const guard = consumeRateLimit(request, 'dro-derivatives-pressure-snapshot', 3);
  if (!guard.allowed) return NextResponse.json(
    { ok: false, error: 'Derivatives analysis rate limit reached.', retryAfter: guard.retryAfter },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(guard.retryAfter) } },
  );
  if (tooLarge(request, 2_048)) return NextResponse.json(
    { ok: false, error: 'Request body is too large.' },
    { status: 413, headers: { 'Cache-Control': 'no-store' } },
  );
  if (!process.env.DATABASE_URL) return NextResponse.json(
    { ok: false, error: 'Persisted market evidence is unavailable; no derivatives setup can be evaluated.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );

  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2_048) return NextResponse.json(
      { ok: false, error: 'Request body is too large.' },
      { status: 413, headers: { 'Cache-Control': 'no-store' } },
    );
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json(
      { ok: false, error: 'A JSON object is required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    const symbolValue = (body as Record<string, unknown>).symbol;
    if (typeof symbolValue !== 'string' || !/^[A-Z0-9]{2,20}$/i.test(symbolValue.trim())) {
      return NextResponse.json(
        { ok: false, error: 'A valid Futures symbol is required.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const snapshot = await buildDerivativesPressureSnapshot({ symbol: symbolValue });
    return NextResponse.json({
      ok: true,
      ...snapshot,
      execution: {
        directionalApproval: false,
        liveOrdersCreated: false,
        note: 'Research context only. This endpoint cannot authorize or submit exchange orders.',
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const malformedJson = error instanceof SyntaxError;
    return NextResponse.json(
      { ok: false, error: malformedJson ? 'Malformed JSON request body.' :
        error instanceof Error ? error.message : 'Derivatives snapshot failed safely.' },
      { status: malformedJson ? 400 : 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
