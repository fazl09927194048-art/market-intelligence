import { NextResponse } from 'next/server';
import { getCurrentUser, listUserSecurityEvents } from '@/lib/auth';

const noStore={'Cache-Control':'no-store, private'};
export async function GET(request:Request) {
  const user=await getCurrentUser(request.headers.get('cookie'));
  if(!user) return NextResponse.json({ok:false,error:'برای مشاهده هشدارهای امنیتی وارد حساب شو.'},{status:401,headers:noStore});
  try {
    const events=await listUserSecurityEvents(user.id);
    return NextResponse.json({ok:true,events},{headers:noStore});
  } catch {
    return NextResponse.json({ok:false,error:'دریافت رویدادهای امنیتی ممکن نشد.'},{status:503,headers:noStore});
  }
}
