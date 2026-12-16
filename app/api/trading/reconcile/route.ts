import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {runExchangeReconciliation} from '@/lib/trade-lifecycle';
export const dynamic='force-dynamic';
export async function POST(req:NextRequest){
 try{
  if(!isSameOriginRequest(req)) return NextResponse.json({ok:false,error:'Cross-origin reconciliation requests are blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-reconcile',10); if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const userId=await getSessionUserId(); const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192); if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status}); const body=parsed.value;
  let exchangeId=String(body.exchangeId||''); const symbol=body.symbol?String(body.symbol).toUpperCase():undefined;
  if(!exchangeId){const xs=await listExchanges(userId);if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});exchangeId=String(xs[0].id)}
  const result=await runExchangeReconciliation(userId,exchangeId,symbol);
  return NextResponse.json({ok:true,exchangeId,symbol:symbol||null,...result},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  if(e instanceof ReconciliationLockUnavailableError)return NextResponse.json({ok:false,error:e.message,code:'RECONCILIATION_IN_PROGRESS'},{status:409,headers:{'Retry-After':'3','Cache-Control':'no-store'}});
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Reconciliation failed'},{status:502});
 }
}