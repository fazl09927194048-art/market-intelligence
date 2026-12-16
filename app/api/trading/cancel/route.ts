import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,audit,withExchangeReconciliationLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
export const dynamic='force-dynamic';
const PROTECTION_TYPES=new Set(['STOP','STOP_MARKET','STOP_LOSS','STOP_LOSS_LIMIT','TAKE_PROFIT','TAKE_PROFIT_MARKET','TAKE_PROFIT_LIMIT','TRAILING_STOP_MARKET']);
async function postCancelUnlocked(req:NextRequest){
 try{
  if(!isSameOriginRequest(req))return NextResponse.json({ok:false,error:'Cross-origin order cancellation is blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-cancel',8);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192);if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const b=parsed.value,userId=await getSessionUserId();
  const symbol=String(b.symbol||'').trim().toUpperCase(),exchangeId=String(b.exchangeId||'').trim();
  const orderId=b.orderId===undefined?undefined:String(b.orderId).trim();
  const clientOrderId=b.clientOrderId===undefined?undefined:String(b.clientOrderId).trim();
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)||!exchangeId||exchangeId.length>128||(!orderId&&!clientOrderId)||orderId&&orderId.length>128||clientOrderId&&clientOrderId.length>128)
   return NextResponse.json({ok:false,error:'Valid exchangeId, symbol and orderId or clientOrderId are required.'},{status:400});
  const x=await getExchange(userId,exchangeId);
  if(!x.record.permissions?.trading) return NextResponse.json({ok:false,error:'Trading permission is disabled on this API key; order cancellation was blocked.'},{status:403,headers:{'Cache-Control':'no-store'}});
  let current:any=null;
  try{current=await exchangeManager.status(x.record.name,x.credentials,symbol,orderId,clientOrderId)}catch{return NextResponse.json({ok:false,error:'Order details could not be verified; cancellation was blocked to preserve any active protection.'},{status:503,headers:{'Cache-Control':'no-store'}})}
  const type=String(current?.type||current?.origType||'').toUpperCase();
  if(!current||!type)return NextResponse.json({ok:false,error:'Exchange order type could not be verified; cancellation was blocked.'},{status:503,headers:{'Cache-Control':'no-store'}});
  if(PROTECTION_TYPES.has(type)||current?.reduceOnly===true||String(current?.reduceOnly).toLowerCase()==='true'||current?.closePosition===true||String(current?.closePosition).toLowerCase()==='true')
   return NextResponse.json({ok:false,error:'Direct cancellation of a protective Futures order is blocked. Use the protection-management workflow so replacement protection is verified first.',protectionOrder:true},{status:409,headers:{'Cache-Control':'no-store'}});
  const result=await exchangeManager.cancel(x.record.name,x.credentials,symbol,orderId,clientOrderId);
  await audit({userId,action:'CANCEL_ORDER',exchange:x.record.name,symbol,orderId:orderId||clientOrderId,source:'DRO_TOOL',result:'Cancelled',status:String(result.status||'CANCELED')});
  return NextResponse.json({ok:true,order:result},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Cancel failed'},{status:502,headers:{'Cache-Control':'no-store'}})}
}


/** Serialize order cancellation with reconciliation and protection changes. */
export async function POST(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req.clone(),8_192);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const exchangeId=String(parsed.value.exchangeId||'').trim();
  if(!exchangeId||exchangeId.length>128) return NextResponse.json({ok:false,error:'Valid exchangeId is required.'},{status:400});
  return await withExchangeReconciliationLock(userId,exchangeId,()=>postCancelUnlocked(req));
 }catch(error){
  if(error instanceof ReconciliationLockUnavailableError){
   return NextResponse.json({ok:false,error:'RECONCILIATION_IN_PROGRESS',message:'Another exchange operation is in progress. Retry shortly.'},{status:409,headers:{'Cache-Control':'no-store','Retry-After':'3'}});
  }
  return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Cancel failed'},{status:502,headers:{'Cache-Control':'no-store'}});
 }
}
