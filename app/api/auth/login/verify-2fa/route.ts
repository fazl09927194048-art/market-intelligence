import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { completeTwoFactorLogin, sessionCookie } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request:Request) {
  if(!isSameOriginRequest(request)) return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers:{'Cache-Control':'no-store'}});
  const rate=consumeRateLimit(request,'auth-login-2fa',8);
  if(!rate.allowed) return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,4096);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status,headers:{'Cache-Control':'no-store'}});
  try {
    const result=await completeTwoFactorLogin(
      String(parsed.value.challengeToken||''),
      String(parsed.value.code||''),
      {ip:process.env.TRUST_PROXY_HEADERS==='true' ? ((request.headers.get('x-real-ip')||request.headers.get('x-forwarded-for')||'').split(',')[0].trim().slice(0,128)||undefined) : undefined,userAgent:request.headers.get('user-agent')||undefined}
    );
    const response=NextResponse.json({ok:true,user:result.user},{headers:{'Cache-Control':'no-store'}});
    response.headers.append('Set-Cookie',sessionCookie(result.token,result.expires));
    return response;
  } catch(error) {
    const message=error instanceof Error?error.message:'تأیید دومرحله‌ای انجام نشد';
    return NextResponse.json({ok:false,error:message},{status:message.includes('Database')||message.includes('AUTH_')?503:401,headers:{'Cache-Control':'no-store'}});
  }
}
