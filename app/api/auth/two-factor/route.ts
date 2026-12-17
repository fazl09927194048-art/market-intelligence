import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { disableTwoFactor, enableTwoFactor, getCurrentUser, getTwoFactorStatus, regenerateRecoveryCodes, startTwoFactorSetup } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

const headers={'Cache-Control':'no-store, private'};
export async function GET(request:Request) {
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user) return NextResponse.json({ok:false,error:'برای ادامه وارد حساب شو.'},{status:401,headers});
  try { return NextResponse.json({ok:true,...await getTwoFactorStatus(user.id)},{headers}); }
  catch { return NextResponse.json({ok:false,error:'وضعیت احراز هویت دومرحله‌ای در دسترس نیست.'},{status:503,headers}); }
}

export async function POST(request:Request) {
  if(!isSameOriginRequest(request)) return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers});
  const rate=consumeRateLimit(request,'auth-two-factor',5);
  if(!rate.allowed) return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است.'},{status:429,headers:{...headers,'Retry-After':String(rate.retryAfter)}});
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user) return NextResponse.json({ok:false,error:'نشست معتبر نیست.'},{status:401,headers});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,8192);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status,headers});
  const action=String(parsed.value.action||'');
  try {
    if(action==='setup') {
      const result=await startTwoFactorSetup(user.id);
      return NextResponse.json({ok:true,...result},{headers});
    }
    if(action==='enable') {
      const recoveryCodes=await enableTwoFactor(user.id,String(parsed.value.code||''));
      return NextResponse.json({ok:true,recoveryCodes,message:'احراز هویت دومرحله‌ای فعال شد. کدهای بازیابی را ذخیره کن؛ برای ورود دوباره باید با کد دومرحله‌ای وارد شوی.'},{headers});
    }
    if(action==='regenerate') {
      const recoveryCodes=await regenerateRecoveryCodes(user.id,String(parsed.value.password||''),String(parsed.value.code||''));
      return NextResponse.json({ok:true,recoveryCodes,message:'کدهای بازیابی قبلی باطل و ۱۰ کد تازه صادر شدند. این کدها فقط همین بار نمایش داده می‌شوند.'},{headers});
    }
    if(action==='disable') {
      await disableTwoFactor(user.id,String(parsed.value.password||''),String(parsed.value.code||''));
      return NextResponse.json({ok:true,message:'احراز هویت دومرحله‌ای غیرفعال شد و همه نشست‌ها بسته شدند.'},{headers});
    }
    return NextResponse.json({ok:false,error:'عملیات نامعتبر است.'},{status:400,headers});
  } catch(error) {
    const message=error instanceof Error?error.message:'عملیات دومرحله‌ای انجام نشد';
    return NextResponse.json({ok:false,error:message},{status:message.includes('Database')||message.includes('AUTH_')?503:400,headers});
  }
}
