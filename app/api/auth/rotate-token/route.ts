import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { clearSessionCookie, getCurrentUser, rotateUserAccountToken } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';
export async function POST(request:Request){
  if(!isSameOriginRequest(request)) return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403});
  const rate=consumeRateLimit(request,'auth-rotate-token',3);
  if(!rate.allowed) return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user) return NextResponse.json({ok:false,error:'برای ادامه وارد حساب شو.'},{status:401});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,8192);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  try{
    const accountToken=await rotateUserAccountToken(user.id,String(parsed.value.password||''));
    const response=NextResponse.json({ok:true,accountToken,message:'توکن قبلی باطل شد. توکن جدید را همین حالا ذخیره کن.'},{headers:{'Cache-Control':'no-store'}});
    response.headers.append('Set-Cookie',clearSessionCookie());return response;
  }catch(e){const message=e instanceof Error?e.message:'تعویض توکن انجام نشد';return NextResponse.json({ok:false,error:message},{status:message.includes('Database')?503:400});}
}
