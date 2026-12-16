import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { clearSessionCookie, logoutUser } from '@/lib/auth';

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  await logoutUser(request.headers.get('cookie'));
  const response = NextResponse.json({ ok:true });
  response.headers.append('Set-Cookie', clearSessionCookie());
  return response;
}
