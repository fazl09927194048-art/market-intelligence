import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { changeUserPassword, clearSessionCookie, getCurrentUser } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';
export async function POST(request:Request){
  if(!isSameOriginRequest(request)) return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403});
  const rate=consumeRateLimit(request,'auth-change-password',5);
  if(!rate.allowed) return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user) return NextResponse.json({ok:false,error:'برای ادامه وارد حساب شو.'},{status:401});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,8192);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  try{
    await changeUserPassword(user.id,String(parsed.value.currentPassword||''),String(parsed.value.newPassword||''));
    const response=NextResponse.json({ok:true,message:'رمز عبور تغییر کرد؛ برای امنیت دوباره وارد شو.'},{headers:{'Cache-Control':'no-store'}});
    response.headers.append('Set-Cookie',clearSessionCookie());return response;
  }catch(e){const message=e instanceof Error?e.message:'تغییر رمز انجام نشد';return NextResponse.json({ok:false,error:message},{status:message.includes('Database')?503:400});}
}
