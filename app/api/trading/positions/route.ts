import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges} from '@/lib/exchange/db';
import {syncActiveTradeValuations} from '@/lib/trade-lifecycle';
import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'trading-position-sync',8);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 try{
  const userId=await getSessionUserId(); let exchangeId=req.nextUrl.searchParams.get('exchangeId')||''; const rawSymbol=req.nextUrl.searchParams.get('symbol'); const symbol=rawSymbol?.trim().toUpperCase()||undefined;
  if(exchangeId.length>128||symbol&&!/^[A-Z0-9]{2,20}$/.test(symbol))return NextResponse.json({ok:false,error:'Invalid exchangeId or symbol.'},{status:400,headers:{'Cache-Control':'no-store'}});
  if(!exchangeId){const xs=await listExchanges(userId);if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});exchangeId=String(xs[0].id)}
  const sync=await syncActiveTradeValuations(userId,exchangeId,symbol);
  return NextResponse.json({ok:true,exchangeId,symbol: symbol||null,...sync},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Position sync failed'},{status:502})}
}