import { NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { setEmergencyStop, audit } from '@/lib/exchange/db';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rate = consumeRateLimit(request, 'trading-emergency-stop', 10);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, {
      status: 429,
      headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
    });
  }

  const origin = request.headers.get('origin');
  if (!origin) {
    return NextResponse.json({ ok: false, error: 'ORIGIN_REQUIRED' }, { status: 403 });
  }
  try {
    if (new URL(origin).host.toLowerCase() !== new URL(request.url).host.toLowerCase()) {
      return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ ok: false, error: 'INVALID_ORIGIN' }, { status: 403 });
  }

  if (!(request.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
    return NextResponse.json({ ok: false, error: 'JSON_REQUIRED' }, { status: 415 });
  }
  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 4_096);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
  if (typeof parsed.value.enabled !== 'boolean') {
    return NextResponse.json({ ok: false, error: 'ENABLED_BOOLEAN_REQUIRED' }, { status: 400 });
  }

  try {
    const userId = await getSessionUserId();
    const enabled = parsed.value.enabled;
    await setEmergencyStop(userId, enabled);
    await audit({
      userId,
      action: enabled ? 'EMERGENCY_STOP_ON' : 'EMERGENCY_STOP_OFF',
      source: 'USER',
      result: enabled ? 'Trading blocked' : 'Trading unblocked',
      status: 'OK',
    });
    return NextResponse.json({ ok: true, emergencyStop: enabled }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Emergency stop failed' }, { status: 503 });
  }
}
