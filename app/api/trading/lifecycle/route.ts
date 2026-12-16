import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {reconcileOrderLifecycle} from '@/lib/trade-lifecycle';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {isSameOriginRequest} from '@/lib/origin-guard';

export const dynamic='force-dynamic';

export async function POST(req:NextRequest){
 try{
  if(!isSameOriginRequest(req))return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers:{'Cache-Control':'no-store'}});
  const rate=consumeRateLimit(req,'trading-lifecycle',6);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,4_096);if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const userId=await getSessionUserId();
  const body=parsed.value;
  let exchangeId=String(body.exchangeId||'');
  const symbol=body.symbol?String(body.symbol).trim().toUpperCase():undefined;
  if(exchangeId.length>128||symbol&&!/^[A-Z0-9]{2,20}$/.test(symbol))return NextResponse.json({ok:false,error:'Invalid exchangeId or symbol.'},{status:400});
  if(!exchangeId){
   const xs=await listExchanges(userId);
   if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});
   exchangeId=String(xs[0].id);
  }
  const result=await reconcileOrderLifecycle(userId,exchangeId,symbol);
  return NextResponse.json({ok:true,exchangeId,symbol: symbol||null,lifecycle:result},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  if(e instanceof ReconciliationLockUnavailableError)return NextResponse.json({ok:false,error:e.message,code:'RECONCILIATION_IN_PROGRESS'},{status:409,headers:{'Retry-After':'3','Cache-Control':'no-store'}});
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Lifecycle reconciliation failed'},{status:502});
 }
}
