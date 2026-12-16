import {NextResponse} from 'next/server';
import {setEmergencyStop,audit,withUserTradingControlLock} from '@/lib/exchange/db';
import {getSessionUserId} from '@/lib/exchange/session';
export const dynamic='force-dynamic';
export async function POST(req:Request){
 try{
  const userId=await getSessionUserId();
  const b=await req.json().catch(()=>({}));
  const enabled=b.enabled!==false;
  await withUserTradingControlLock(userId,async()=>{
   await setEmergencyStop(userId,enabled);
   await audit({userId,action:enabled?'EMERGENCY_STOP_ON':'EMERGENCY_STOP_OFF',source:'USER',result:enabled?'Trading blocked':'Trading unblocked',status:'OK'});
  });
  return NextResponse.json({ok:true,emergencyStop:enabled},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Emergency stop failed'},{status:503,headers:{'Cache-Control':'no-store'}});
 }
}
