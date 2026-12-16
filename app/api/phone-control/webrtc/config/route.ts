import {NextRequest,NextResponse} from 'next/server';
import {getCurrentUser} from '@/lib/auth';
import {getDeviceToken} from '@/lib/dro-phone-control';
import {consumeRateLimit} from '@/lib/request-guard';
import {createEphemeralTurnConfig} from '@/lib/turn-credentials';

export const dynamic='force-dynamic';

export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-webrtc-config',30);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const auth=req.headers.get('authorization')||'';
 const bearer=auth.startsWith('Bearer ')?auth.slice(7).trim():'';
 const device=bearer?await getDeviceToken(bearer):null;
 const user=device?null:await getCurrentUser(req.headers.get('cookie'));
 if(!user&&!device)return NextResponse.json({ok:false,error:'AUTH_REQUIRED'},{status:401,headers:{'Cache-Control':'no-store'}});
 const urls=(process.env.DRO_TURN_URLS||'').split(',').map(x=>x.trim()).filter(Boolean);
 const sharedSecret=process.env.DRO_TURN_SHARED_SECRET||'';
 const servers:any[]=[{urls:'stun:stun.l.google.com:19302'}];
 let turnExpiresAt:number|null=null;
 if(urls.length&&sharedSecret.length>=32){
  try{
   const ephemeral=createEphemeralTurnConfig(urls,sharedSecret,String(device?.user_id||user?.id));
   servers.push(...ephemeral.servers);
   turnExpiresAt=ephemeral.expiresAt;
  }catch{
   return NextResponse.json({ok:false,error:'TURN_CONFIGURATION_INVALID'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
 }
 return NextResponse.json({ok:true,servers,turnConfigured:servers.length>1,turnCredentialType:turnExpiresAt?'ephemeral':'none',turnExpiresAt},{headers:{'Cache-Control':'no-store','Pragma':'no-cache'}});
}
