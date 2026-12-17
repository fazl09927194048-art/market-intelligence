import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { clearLoginFailures, isLoginTemporarilyBlocked, loginUser, recordFailedLogin, sessionCookie } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok:false,error:'CROSS_ORIGIN_BLOCKED' },{status:403,headers:{'Cache-Control':'no-store'}});
  const rate=consumeRateLimit(request,'auth-login',10);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است. کمی بعد دوباره تلاش کن.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  let identifier='';
  const ip: string | undefined = process.env.TRUST_PROXY_HEADERS==='true' ? ((request.headers.get('x-real-ip')||request.headers.get('x-forwarded-for')||'').split(',')[0].trim().slice(0,128)||undefined) : undefined;
  try{
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,16_384);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status,headers:{'Cache-Control':'no-store'}});
    identifier=String(parsed.value.identifier||'');
    const password=String(parsed.value.password||'');
    const blockedSeconds=await isLoginTemporarilyBlocked(identifier,ip);
    if(blockedSeconds>0)return NextResponse.json({ok:false,error:'به‌دلیل تلاش‌های ناموفق، ورود موقتاً مسدود شده است.'},{status:429,headers:{'Retry-After':String(blockedSeconds),'Cache-Control':'no-store'}});
    const result=await loginUser(identifier,password,{ip,userAgent:request.headers.get('user-agent')||undefined});
    await clearLoginFailures(identifier,ip);
    if ('challengeRequired' in result && result.challengeRequired) {
      return NextResponse.json({ok:true,challengeRequired:true,challengeToken:result.challengeToken,expiresIn:result.expiresIn},{headers:{'Cache-Control':'no-store'}});
    }
    const response=NextResponse.json({ok:true,user:result.user},{headers:{'Cache-Control':'no-store'}});
    response.headers.append('Set-Cookie',sessionCookie(result.token,result.expires));
    return response;
  }catch(e){
    const message=e instanceof Error?e.message:'ورود انجام نشد';
    if(identifier && !message.includes('Database')){
      try{await recordFailedLogin(identifier,ip);}catch{return NextResponse.json({ok:false,error:'سرویس کنترل امنیت ورود موقتاً در دسترس نیست.'},{status:503,headers:{'Cache-Control':'no-store'}});}
    }
    return NextResponse.json({ok:false,error:message},{status:message.includes('Database')?503:401,headers:{'Cache-Control':'no-store'}});
  }
}
