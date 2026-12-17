import { isSameOriginRequest } from '@/lib/origin-guard';
import { NextResponse } from 'next/server';
import { findUserForVerification, verifyVerificationCode } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok:false, error:'CROSS_ORIGIN_BLOCKED' }, { status:403, headers:{'Cache-Control':'no-store'} });
  const rate=consumeRateLimit(request,'auth-verification-check',12);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'تعداد تلاش‌های تأیید بیش از حد مجاز است. کمی بعد دوباره تلاش کن.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  try {
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,16_384);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
    const body=parsed.value;
    const channel = body.channel === 'phone' ? 'phone' : 'email';
    const identifier = String(body.identifier || '').trim();
    const code = String(body.code || '').trim();

    const user = await findUserForVerification(identifier);
    if (!user) return NextResponse.json({ ok: false, error: 'حساب پیدا نشد' }, { status: 404 });

    if (channel === 'email') {
      await verifyVerificationCode(user.id, 'email', code);
    } else {
      const sid=process.env.TWILIO_ACCOUNT_SID, token=process.env.TWILIO_AUTH_TOKEN, service=process.env.TWILIO_VERIFY_SERVICE_SID;
      if(!sid || !token || !service) return NextResponse.json({ok:false,error:'SMS OTP هنوز پیکربندی نشده است'},{status:501});
      if(!user.phone) return NextResponse.json({ok:false,error:'برای این حساب شماره تلفن ثبت نشده است'},{status:400});
      const bodyParams=new URLSearchParams({To:user.phone,Code:code});
      const auth=Buffer.from(`${sid}:${token}`).toString('base64');
      const r=await fetch(`https://verify.twilio.com/v2/Services/${service}/VerificationCheck`,{method:'POST',headers:{Authorization:`Basic ${auth}`,'Content-Type':'application/x-www-form-urlencoded'},body:bodyParams});
      if(!r.ok) return NextResponse.json({ok:false,error:'تأیید پیامک ناموفق بود'},{status:400});
      const result=await r.json();
      if(result.status!=='approved') return NextResponse.json({ok:false,error:'کد تأیید نادرست است'},{status:400});
    }
    return NextResponse.json({ ok: true, channel });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'تأیید کد انجام نشد';
    const status = message.includes('Database') || message.includes('ENOTFOUND') || message.includes('ECONN') ? 503 : 400;
    return NextResponse.json({ ok: false, error: message }, { status });
  }
}
