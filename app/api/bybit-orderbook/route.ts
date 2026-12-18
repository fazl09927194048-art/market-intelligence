import {consumeRateLimit} from '@/lib/request-guard';
import {validateOrderBookLevels} from '@/lib/market-feed-validation';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'bybit-orderbook',90);if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const symbol=(req.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase(),market=(req.nextUrl.searchParams.get('market')||'FUTURES').toUpperCase();
 if(!/^[A-Z0-9]{2,24}$/.test(symbol)||!['SPOT','FUTURES'].includes(market))return NextResponse.json({error:'Invalid Bybit symbol or market.'},{status:400});
 const limit=Math.min(market==='SPOT'?200:200,Math.max(20,Math.floor(Number(req.nextUrl.searchParams.get('limit')||50))||50)),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
 try{
  const started=performance.now(),url='https://api.bybit.com/v5/market/orderbook?'+new URLSearchParams({category:market==='SPOT'?'spot':'linear',symbol,limit:String(limit)});
  const res=await fetch(url,{signal:controller.signal,cache:'no-store'});if(!res.ok)throw new Error('Bybit order book HTTP '+res.status);
  const body=await res.json();if(body?.retCode!==0||!body?.result)throw new Error(body?.retMsg||'Malformed Bybit order book response');
  const b=body.result,valid=validateOrderBookLevels(b.b,b.a);if(!valid.valid)return NextResponse.json({error:'Bybit order book failed integrity validation.',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});
  const bids=valid.bids,asks=valid.asks,buyValue=bids.reduce((s,x)=>s+x.value,0),sellValue=asks.reduce((s,x)=>s+x.value,0),total=buyValue+sellValue;if(!Number.isFinite(total)||total<=0)throw new Error('Invalid Bybit aggregate depth');
  const buyPct=buyValue/total*100;
  return NextResponse.json({symbol,bids,asks,buyValue,sellValue,buyPct,sellPct:100-buyPct,imbalance:(buyValue-sellValue)/total*100,latencyMs:Math.round(performance.now()-started),source:'Bybit V5',marketType:market,providerTime:b.ts,updateId:b.u,fetchedAt:new Date().toISOString(),dataValid:true},{headers:{'Cache-Control':'no-store','X-Data-Quality':'validated'}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Bybit order book unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}finally{clearTimeout(timer)}
}
