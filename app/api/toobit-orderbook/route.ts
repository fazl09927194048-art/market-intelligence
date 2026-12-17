import {consumeRateLimit} from '@/lib/request-guard';
import {validateOrderBookLevels} from '@/lib/market-feed-validation';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'toobit-orderbook',90);
 if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const marketType=(request.nextUrl.searchParams.get('market')||'FUTURES').toUpperCase();
 const symbol=(request.nextUrl.searchParams.get('symbol')||(marketType==='SPOT'?'BTCUSDT':'BTC-SWAP-USDT')).toUpperCase();
 if(!['SPOT','FUTURES'].includes(marketType)||!(/^[A-Z0-9]{2,20}$/.test(symbol)&&marketType==='SPOT'||/^[A-Z0-9-]{2,32}$/.test(symbol)&&marketType==='FUTURES'&&symbol.endsWith('-SWAP-USDT')))return NextResponse.json({error:'Invalid market symbol.'},{status:400});
 const limit=Math.min(100,Math.max(20,Math.floor(Number(request.nextUrl.searchParams.get('limit')||20))));
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
 try{
  const url='https://api.toobit.com/quote/v1/depth?'+new URLSearchParams({symbol,limit:String(limit)});
  const started=performance.now(),response=await fetch(url,{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}});
  if(!response.ok)throw new Error('Toobit order book returned HTTP '+response.status+'.');
  const raw:unknown=await response.json();if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Malformed Toobit order book.');
  const book=raw as {b?:unknown;a?:unknown;t?:unknown},validated=validateOrderBookLevels(book.b,book.a);
  if(!validated.valid)return NextResponse.json({error:'Toobit order book failed integrity validation.',dataValid:false},{status:503,headers:{'Cache-Control':'no-store','X-Data-Quality':'invalid'}});
  const bids=validated.bids,asks=validated.asks,buyValue=bids.reduce((s,x)=>s+x.value,0),sellValue=asks.reduce((s,x)=>s+x.value,0),total=buyValue+sellValue;
  if(!Number.isFinite(total)||total<=0)throw new Error('Invalid aggregate depth.');
  const buyPct=buyValue/total*100;
  return NextResponse.json({symbol,bids,asks,buyValue,sellValue,buyPct,sellPct:100-buyPct,imbalance:(buyValue-sellValue)/total*100,latencyMs:Math.round(performance.now()-started),source:'Toobit',marketType,fetchedAt:new Date().toISOString(),providerTime:book.t,dataValid:true},{headers:{'Cache-Control':'no-store','X-Data-Quality':'valid'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Toobit order book unavailable.',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});}
 finally{clearTimeout(timer);}
}