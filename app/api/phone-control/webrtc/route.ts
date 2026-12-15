import {NextRequest,NextResponse} from 'next/server';
import {getCurrentUser} from '@/lib/auth';
import {acknowledgeSignals,postSignal,pullSignals} from '@/lib/phone-webrtc';
import {getDeviceToken} from '@/lib/dro-phone-control';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';

export const dynamic='force-dynamic';

async function identity(req:NextRequest){
 const auth=req.headers.get('authorization')||'';
 if(auth.startsWith('Bearer ')){
  const device=await getDeviceToken(auth.slice(7));
  if(!device)return {error:NextResponse.json({ok:false,error:'DEVICE_UNAUTHORIZED'},{status:401})};
  return {party:'device' as const,deviceId:device.device_id};
 }
 const user=await getCurrentUser(req.headers.get('cookie'));
 if(!user)return {error:NextResponse.json({ok:false,error:'AUTH_REQUIRED'},{status:401})};
 return {party:'web' as const,userId:user.id};
}

export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-webrtc-poll',240);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 try{
  const who=await identity(req);if('error'in who)return who.error;
  const sid=req.nextUrl.searchParams.get('sessionId')||'';
  const signals=await pullSignals(sid,who.party,who.userId,who.deviceId);
  return NextResponse.json({ok:true,signals},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'SIGNAL_PULL_FAILED'},{status:400,headers:{'Cache-Control':'no-store'}});
 }
}

export async function POST(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-webrtc-post',120);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 try{
  const who=await identity(req);if('error'in who)return who.error;
  if(who.party==='web'){const origin=req.headers.get('origin');if(!origin)return NextResponse.json({ok:false,error:'ORIGIN_REQUIRED'},{status:403,headers:{'Cache-Control':'no-store'}});try{if(new URL(origin).origin!==req.nextUrl.origin)return NextResponse.json({ok:false,error:'CROSS_ORIGIN_REQUEST_BLOCKED'},{status:403,headers:{'Cache-Control':'no-store'}})}catch{return NextResponse.json({ok:false,error:'INVALID_ORIGIN'},{status:403,headers:{'Cache-Control':'no-store'}})}}
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,24_576);
  if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const b=parsed.value;
  const sid=String(b?.sessionId||'');
  if(Array.isArray(b?.ackIds)){
   const result=await acknowledgeSignals(sid,who.party,b.ackIds,who.userId,who.deviceId);
   return NextResponse.json(result,{headers:{'Cache-Control':'no-store'}});
  }
  const payload=b?.payload;
  if(!sid||!payload||typeof payload!=='object'||Array.isArray(payload))
   return NextResponse.json({ok:false,error:'INVALID_SIGNAL_PAYLOAD'},{status:400});
  return NextResponse.json(await postSignal(sid,who.party,payload,who.userId,who.deviceId),{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'SIGNAL_POST_FAILED'},{status:400,headers:{'Cache-Control':'no-store'}});
 }
}
