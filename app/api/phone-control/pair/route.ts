import { NextRequest, NextResponse } from 'next/server';
import { pairDevice } from '@/lib/dro-phone-control';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request: NextRequest) {
  const rate = consumeRateLimit(request, 'phone-pair', 8);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'TOO_MANY_PAIR_ATTEMPTS', retryAfter: rate.retryAfter }, {
      status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
    });
  }
  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 16_384);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
  const body = parsed.value;
  if (!body.code || !body.deviceId) {
    return NextResponse.json({ ok: false, error: 'PAIRING_CODE_AND_DEVICE_ID_REQUIRED' }, { status: 400 });
  }
  try {
    const result = await pairDevice({
      code: String(body.code),
      deviceId: String(body.deviceId),
      name: String(body.name || 'Android'),
      platform: String(body.platform || 'android'),
      publicKey: typeof body.publicKey === 'string' ? body.publicKey.slice(0, 8_000) : undefined,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'PAIRING_FAILED' }, { status: 400 });
  }
}
