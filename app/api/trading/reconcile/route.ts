import {NextRequest,NextResponse} from 'next/server';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges} from '@/lib/exchange/db';
import {reconcileOrderLifecycle,syncActiveTradeValuations} from '@/lib/trade-lifecycle';
import {evaluateTradeExits} from '@/lib/trade-exit-engine';
export const dynamic='force-dynamic';
function sameOrigin(req:NextRequest){const origin=req.headers.get('origin');if(!origin)return false;try{return new URL(origin).host.toLowerCase()===req.nextUrl.host.toLowerCase();}catch{return false;}}
export async function POST(req:NextRequest){
 try{
  if(!sameOrigin(req)) return NextResponse.json({ok:false,error:'Cross-origin reconciliation requests are blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-reconcile',10); if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const userId=await getSessionUserId(); const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192); if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status}); const body=parsed.value;
  let exchangeId=String(body.exchangeId||''); const symbol=body.symbol?String(body.symbol).toUpperCase():undefined;
  if(!exchangeId){const xs=await listExchanges(userId);if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});exchangeId=String(xs[0].id)}
  const lifecycle=await reconcileOrderLifecycle(userId,exchangeId,symbol);
  const valuation=await syncActiveTradeValuations(userId,exchangeId,symbol);
  const exits=await evaluateTradeExits(userId,exchangeId,symbol);
  return NextResponse.json({ok:true,exchangeId,symbol:symbol||null,lifecycle,valuation,exits},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Reconciliation failed'},{status:502})}
}