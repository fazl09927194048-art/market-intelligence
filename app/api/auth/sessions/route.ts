import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { getCurrentUser, listUserSessions, revokeOtherUserSessions, revokeUserSession } from '@/lib/auth';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';
const noStore={ 'Cache-Control':'no-store, private' };
export async function GET(request:Request){
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user)return NextResponse.json({ok:false,error:'برای مشاهده نشست‌ها وارد حساب شو.'},{status:401,headers:noStore});
  try{return NextResponse.json({ok:true,sessions:await listUserSessions(user.id,request.headers.get('cookie'))},{headers:noStore});}
  catch{return NextResponse.json({ok:false,error:'دریافت نشست‌ها ممکن نشد.'},{status:503,headers:noStore});}
}
export async function DELETE(request:Request){
  if(!isSameOriginRequest(request))return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers:noStore});
  const rate=consumeRateLimit(request,'auth-revoke-session',10);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'تعداد درخواست‌ها بیش از حد مجاز است.'},{status:429,headers:{...noStore,'Retry-After':String(rate.retryAfter)}});
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user)return NextResponse.json({ok:false,error:'نشست معتبر نیست.'},{status:401,headers:noStore});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,4096);
  if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status,headers:noStore});
  try{
    if(parsed.value.revokeOthers===true){
      const count=await revokeOtherUserSessions(user.id,request.headers.get('cookie'));
      return NextResponse.json({ok:true,revoked:count},{headers:noStore});
    }
    const id=String(parsed.value.sessionId||'');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
      return NextResponse.json({ok:false,error:'شناسه نشست نامعتبر است.'},{status:400,headers:noStore});
    const revoked=await revokeUserSession(user.id,id,request.headers.get('cookie'));
    return NextResponse.json({ok:true,revoked},{headers:noStore});
  }catch{return NextResponse.json({ok:false,error:'ابطال نشست انجام نشد.'},{status:503,headers:noStore});}
}
