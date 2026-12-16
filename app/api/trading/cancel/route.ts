import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,audit,withExchangeReconciliationLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';

export const dynamic='force-dynamic';

async function postCancelUnlocked(req:NextRequest){
 const userId=await getSessionUserId();
 const b=await req.json();
 const x=await getExchange(userId,String(b.exchangeId));
 const symbol=String(b.symbol||'').toUpperCase();
 if(!x.record.permissions?.trading)return NextResponse.json({ok:false,error:'Trading permission is disabled on this API key.'},{status:403});
 const result=await exchangeManager.cancel(x.record.name,x.credentials,symbol,b.orderId?String(b.orderId):undefined,b.clientOrderId?String(b.clientOrderId):undefined);
 await audit({userId,action:'CANCEL_ORDER',exchange:x.record.name,symbol,orderId:b.orderId,source:'DRO_TOOL',result:'Cancellation requested; exchange status returned',status:String(result.status||'UNKNOWN')});
 return NextResponse.json({ok:true,order:result},{headers:{'Cache-Control':'no-store'}});
}

/** Serialize cancellation against reconciliation, protection changes and new orders. */
export async function POST(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const body=await req.clone().json().catch(()=>({}));
  const exchangeId=String(body.exchangeId||'');
  if(!exchangeId)return NextResponse.json({ok:false,error:'exchangeId is required.'},{status:400});
  return await withExchangeReconciliationLock(userId,exchangeId,()=>postCancelUnlocked(req));
 }catch(e){
  if(e instanceof ReconciliationLockUnavailableError)return NextResponse.json({ok:false,error:e.message,code:'RECONCILIATION_IN_PROGRESS'},{status:409,headers:{'Retry-After':'3','Cache-Control':'no-store'}});
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Cancel failed'},{status:502});
 }
}
