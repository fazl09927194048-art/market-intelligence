import {NextRequest,NextResponse} from 'next/server';
import {getCurrentUser} from '@/lib/auth';
import {createAction} from '@/lib/dro-phone-control';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';

export function planPhoneCommand(message:string){
 const m=message.trim().toLowerCase();
 if(/\bback\b/.test(m)||/برگرد|عقب/.test(m))return {actionType:'BACK',payload:{}};
 if(/\bhome\b/.test(m)||/خانه|صفحه اصلی/.test(m))return {actionType:'HOME',payload:{}};
 if(/\brecent\b/.test(m)||/برنامه قبلی|برنامه های اخیر|برنامه‌های اخیر|برنامه‌های قبلی/.test(m))return {actionType:'RECENT',payload:{}};
 if(/بالا بکش|\bscroll\s+up\b/.test(m))return {actionType:'SCROLL',payload:{direction:'up',amount:0.7}};
 if(/\bscroll\b|پایین بکش|صفحه رو پایین/.test(m))return {actionType:'SCROLL',payload:{direction:'down',amount:0.7}};
 return null;
}

export async function POST(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-command',20);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const origin=req.headers.get('origin');
 if(origin&&origin!==req.nextUrl.origin)return NextResponse.json({ok:false,error:'CROSS_ORIGIN_REQUEST_BLOCKED'},{status:403});
 if(!req.headers.get('content-type')?.toLowerCase().includes('application/json'))return NextResponse.json({ok:false,error:'JSON_REQUIRED'},{status:415});
 const u=await getCurrentUser(req.headers.get('cookie'));
 if(!u)return NextResponse.json({ok:false,error:'AUTH_REQUIRED'},{status:401});
 const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192);
 if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
 const b=parsed.value;
 const message=String(b?.message||'').trim().slice(0,2000);
 if(!message)return NextResponse.json({ok:false,error:'MESSAGE_REQUIRED'},{status:400});
 if(!b?.sessionId||typeof b.sessionId!=='string'||b.sessionId.length>128)return NextResponse.json({ok:false,error:'SESSION_REQUIRED'},{status:400});
 const p=planPhoneCommand(message);
 if(!p)return NextResponse.json({ok:true,planned:false,text:'این فرمان هنوز در فهرست فرمان‌های پشتیبانی‌شده نیست؛ برای جلوگیری از اجرای اشتباه، آن را ارسال نکردم.'});
 if(b.confirmed!==true)return NextResponse.json({ok:false,requiresConfirmation:true,planned:true,plan:p,text:'این فرمان کنترل گوشی است. برای اجرا تأیید کن.'},{status:409});
 try{
  const action=await createAction(u.id,b.sessionId,p.actionType,p.payload,typeof b.idempotencyKey==='string'?b.idempotencyKey.slice(0,160):undefined);
  return NextResponse.json({ok:true,planned:true,action},{headers:{'Cache-Control':'no-store'}});
 }catch(error){
  const reason=error instanceof Error?error.message:'PHONE_COMMAND_FAILED';
  const status=reason==='PHONE_SESSION_NOT_ACTIVE'?409:reason==='OBSERVE_MODE_READ_ONLY'?403:reason.startsWith('INVALID_')||reason.startsWith('UNSUPPORTED_')?400:500;
  return NextResponse.json({ok:false,error:reason},{status,headers:{'Cache-Control':'no-store'}});
 }
}
