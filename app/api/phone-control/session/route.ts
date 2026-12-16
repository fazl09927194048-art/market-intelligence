import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { createPairing, createPhoneSession, emergencyStop, getPhoneOverview, updatePhoneSessionMode } from '@/lib/dro-phone-control';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

async function user(request: NextRequest) {
  return getCurrentUser(request.headers.get('cookie'));
}

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'phone-session-read', 120);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, {
    status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
  });
  const current = await user(request);
  if (!current) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401 });
  return NextResponse.json({ ok: true, ...await getPhoneOverview(current.id) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  const origin=request.headers.get('origin');
  if(!origin)return NextResponse.json({ok:false,error:'ORIGIN_REQUIRED'},{status:403,headers:{'Cache-Control':'no-store'}});
  try{if(new URL(origin).origin!==request.nextUrl.origin)return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers:{'Cache-Control':'no-store'}})}catch{return NextResponse.json({ok:false,error:'INVALID_ORIGIN'},{status:403,headers:{'Cache-Control':'no-store'}})}
  const rate = consumeRateLimit(request, 'phone-session-write', 30);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, {
    status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
  });
  const current = await user(request);
  if (!current) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401 });
  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 8_192);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
  const body = parsed.value;
  try {
    const action = String(body.action || '');
    if (action === 'pairing-code') {
      return NextResponse.json({ ok: true, ...await createPairing(current.id) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (action === 'start') {
      return NextResponse.json({ ok: true, session: await createPhoneSession(current.id, String(body.mode || 'ASSIST').toUpperCase()) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (action === 'mode') {
      return NextResponse.json({ ok: true, session: await updatePhoneSessionMode(current.id, String(body.mode || '')) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (action === 'emergency-stop') {
      return NextResponse.json({ ok: true, ...await emergencyStop(current.id) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json({ ok: false, error: 'UNKNOWN_ACTION' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'PHONE_CONTROL_FAILED' }, { status: 400 });
  }
}
