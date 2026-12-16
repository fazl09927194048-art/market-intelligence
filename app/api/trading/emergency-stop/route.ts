import {NextResponse} from 'next/server';
import {setEmergencyStop,audit,withUserTradingControlLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {getSessionUserId} from '@/lib/exchange/session';

export const dynamic='force-dynamic';

export async function POST(req:Request){
 try{
  const userId=await getSessionUserId();
  const body=await req.json().catch(()=>({}));
  const enabled=body.enabled!==false;
  await withUserTradingControlLock(userId,async()=>{
   await setEmergencyStop(userId,enabled);
   await audit({
    userId,
    action:enabled?'EMERGENCY_STOP_ON':'EMERGENCY_STOP_OFF',
    source:'USER',
    result:enabled?'Trading blocked':'Trading unblocked',
    status:'OK'
   });
  });
  return NextResponse.json({ok:true,emergencyStop:enabled},{headers:{'Cache-Control':'no-store'}});
 }catch(error){
  if(error instanceof ReconciliationLockUnavailableError){
   return NextResponse.json({
    ok:false,
    emergencyStop:'NOT_CONFIRMED',
    code:'TRADING_CONTROL_BUSY',
    error:'Emergency-stop change was not applied because a trading operation is in progress. Retry and verify the returned emergencyStop state.'
   },{status:409,headers:{'Retry-After':'2','Cache-Control':'no-store'}});
  }
  return NextResponse.json({
   ok:false,
   emergencyStop:'NOT_CONFIRMED',
   error:error instanceof Error?error.message:'Emergency stop failed'
  },{status:503,headers:{'Cache-Control':'no-store'}});
 }
}
