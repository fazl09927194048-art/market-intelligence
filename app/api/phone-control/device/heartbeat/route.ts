import {NextRequest,NextResponse} from 'next/server';
import {getDeviceToken,updatePhoneSessionFromDevice} from '@/lib/dro-phone-control';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';

export async function POST(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-device-heartbeat',60);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const auth=req.headers.get('authorization')||'';
 const token=auth.startsWith('Bearer ')?auth.slice(7):'';
 const d=await getDeviceToken(token);
 if(!d)return NextResponse.json({ok:false,error:'DEVICE_UNAUTHORIZED'},{status:401});
 const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192);
 if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
 const body=parsed.value;
 try{
   const state=String(body.state||'CONNECTED').toUpperCase();
   const battery=Number(body.battery),fps=Number(body.fps),latencyMs=Number(body.latencyMs);
   const result=await updatePhoneSessionFromDevice(token,state,{
     battery:Number.isFinite(battery)?battery:null,
     fps:Number.isFinite(fps)?fps:null,
     latencyMs:Number.isFinite(latencyMs)?latencyMs:null,
     accessibility:Boolean(body.accessibility),
     mediaProjection:Boolean(body.mediaProjection)
   });
   return NextResponse.json({ok:true,deviceId:d.device_public_id,serverTime:new Date().toISOString(),...result});
 }catch(e){
   return NextResponse.json({ok:false,error:e instanceof Error?e.message:'HEARTBEAT_FAILED'},{status:400});
 }
}