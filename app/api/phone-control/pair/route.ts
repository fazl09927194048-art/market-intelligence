import { NextRequest, NextResponse } from 'next/server';
import { pairDevice } from '@/lib/dro-phone-control';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';
import { isSameOriginRequest } from '@/lib/origin-guard';

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  const rate = consumeRateLimit(request, 'phone-pair', 8);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: 'TOO_MANY_PAIR_ATTEMPTS', retryAfter: rate.retryAfter }, {
      status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
    });
  }
  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 16_384);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
  const body = parsed.value;
  const pairingCode=typeof body.code==='string'?body.code.trim().toUpperCase():'';
  const deviceId=typeof body.deviceId==='string'?body.deviceId.trim():'';
  if (!/^[A-F0-9]{8}$/.test(pairingCode) || !/^[A-Za-z0-9._:-]{8,120}$/.test(deviceId)) {
    return NextResponse.json({ ok: false, error: 'VALID_8_CHARACTER_PAIRING_CODE_AND_DEVICE_ID_REQUIRED' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const result = await pairDevice({
      code: pairingCode,
      deviceId,
      name: String(body.name || 'Android'),
      platform: String(body.platform || 'android'),
      publicKey: typeof body.publicKey === 'string' ? body.publicKey.slice(0, 8_000) : undefined,
    });
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'PAIRING_FAILED' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
