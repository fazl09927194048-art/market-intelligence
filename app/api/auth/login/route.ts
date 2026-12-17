import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { loginUser, sessionCookie } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  const rate = consumeRateLimit(request, 'auth-login', 10);
  if (!rate.allowed) return NextResponse.json({ ok:false, error:'تعداد درخواست‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کن.' }, { status:429, headers:{'Retry-After':String(rate.retryAfter), 'Cache-Control':'no-store'} });
  try {
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,16_384);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
    const body=parsed.value;
    const identifier = String(body.identifier || '');
    const password = String(body.password || '');
    const result = await loginUser(identifier, password, {
      ip: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || undefined,
      userAgent: request.headers.get('user-agent') || undefined
    });
    const response = NextResponse.json({ ok:true, user:result.user }, { headers: { 'Cache-Control': 'no-store' } });
    response.headers.append('Set-Cookie', sessionCookie(result.token, result.expires));
    return response;
  } catch (e) {
    const message = e instanceof Error ? e.message : 'ورود انجام نشد';
    return NextResponse.json({ ok:false, error:message }, { status: message.includes('Database') ? 503 : 401 });
  }
}
