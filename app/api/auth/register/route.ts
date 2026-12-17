import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { registerUser, loginUser, sessionCookie } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  const rate = consumeRateLimit(request, 'auth-register', 5);
  if (!rate.allowed) return NextResponse.json({ ok:false, error:'تعداد درخواست‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کن.' }, { status:429, headers:{'Retry-After':String(rate.retryAfter), 'Cache-Control':'no-store'} });
  try {
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,16_384);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
    const body=parsed.value;
    const email = String(body.email || '');
    const password = String(body.password || '');
    const registration = await registerUser({
      name: String(body.name || ''),
      email,
      phone: undefined,
      password
    });
    // Create the first account session immediately so registration unlocks the site.
    // Email verification remains available after sign-up and does not lose the account.
    const session = await loginUser(email, password, {
      ip: request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || undefined,
      userAgent: request.headers.get('user-agent') || undefined
    });
    const response = NextResponse.json({ ok: true, user: session.user, accountToken: registration.accountToken }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    response.headers.append('Set-Cookie', sessionCookie(session.token, session.expires));
    return response;
  } catch (e) {
    const message = e instanceof Error ? e.message : 'ثبت‌نام انجام نشد';
    const status = message.includes('قبلاً') ? 409 : message.includes('Database') ? 503 : 400;
    return NextResponse.json({ ok:false, error:message }, { status });
  }
}
