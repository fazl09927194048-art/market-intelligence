import {NextRequest,NextResponse} from 'next/server';
import {getCurrentUser} from '@/lib/auth';
import {createAction} from '@/lib/dro-phone-control';

function plan(message:string){
 const m=message.trim().toLowerCase();
 // These identifiers match the Android AccessibilityService action contract.
 if(/\\bback\\b/.test(m)||/برگرد|عقب/.test(m))return {actionType:'BACK',payload:{}};
 if(/\\bhome\\b/.test(m)||/خانه|صفحه اصلی/.test(m))return {actionType:'HOME',payload:{}};
 if(/\\brecent\\b/.test(m)||/برنامه قبلی|برنامه های اخیر|برنامه‌های اخیر|برنامه‌های قبلی/.test(m))return {actionType:'RECENT',payload:{}};
 if(/\\bscroll\\b|پایین بکش|صفحه رو پایین/.test(m))return {actionType:'SCROLL',payload:{direction:'down',amount:0.7}};
 if(/بالا بکش|\\bscroll up\\b/.test(m))return {actionType:'SCROLL',payload:{direction:'up',amount:0.7}};
 return null;
}

export async function POST(req:NextRequest){
 const u=await getCurrentUser(req.headers.get('cookie'));
 if(!u)return NextResponse.json({ok:false,error:'AUTH_REQUIRED'},{status:401});
 const b=await req.json().catch(()=>({}));
 const message=String(b?.message||'').slice(0,2000);
 if(!message)return NextResponse.json({ok:false,error:'MESSAGE_REQUIRED'},{status:400});
 if(!b?.sessionId)return NextResponse.json({ok:false,error:'SESSION_REQUIRED'},{status:400});

 const p=plan(message);
 if(!p){
  return NextResponse.json({ok:true,planned:false,text:'این فرمان هنوز در فهرست فرمان‌های پشتیبانی‌شده نیست؛ برای جلوگیری از اجرای اشتباه، آن را ارسال نکردم.'});
 }
 // Every device-control action requires an explicit confirmation.
 if(!b.confirmed)return NextResponse.json({ok:false,requiresConfirmation:true,planned:true,plan:p,text:'این فرمان کنترل گوشی است. برای اجرا تأیید کن.'},{status:409});

 try{
  const action=await createAction(u.id,String(b.sessionId),p.actionType,p.payload,typeof b.idempotencyKey==='string'?b.idempotencyKey.slice(0,160):undefined);
  return NextResponse.json({ok:true,planned:true,action});
 }catch(error){
  const reason=error instanceof Error?error.message:'PHONE_COMMAND_FAILED';
  const status=reason==='PHONE_SESSION_NOT_ACTIVE'?409:reason==='OBSERVE_MODE_READ_ONLY'?403:500;
  return NextResponse.json({ok:false,error:reason},{status});
 }
}
