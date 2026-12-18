import {consumeRateLimit} from '@/lib/request-guard';
import {validateOrderBookLevels} from '@/lib/market-feed-validation';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
const n=(v:unknown)=>{const x=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;return Number.isFinite(x)?x:null};
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'okx-orderbook',90);
 if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const market=(req.nextUrl.searchParams.get('market')||'FUTURES').toUpperCase(),symbol=(req.nextUrl.searchParams.get('symbol')||(market==='SPOT'?'BTC-USDT':'BTC-USDT-SWAP')).toUpperCase();
 if(!['SPOT','FUTURES'].includes(market)||!/^[A-Z0-9-]{3,40}$/.test(symbol)||(market==='FUTURES'?!symbol.endsWith('-USDT-SWAP'):!symbol.endsWith('-USDT')||symbol.endsWith('-SWAP')))return NextResponse.json({error:'Invalid OKX symbol or market.'},{status:400});
 const limit=Math.min(400,Math.max(5,Math.floor(Number(req.nextUrl.searchParams.get('limit')||20))||20)),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
 try{
  const started=performance.now(),base='https://eea.okx.com/api/v5';
  const [bookResponse,instrumentResponse]=await Promise.all([
   fetch(base+'/market/books?'+new URLSearchParams({instId:symbol,sz:String(limit)}),{signal:controller.signal,cache:'no-store'}),
   market==='FUTURES'?fetch(base+'/public/instruments?'+new URLSearchParams({instType:'SWAP',instId:symbol}),{signal:controller.signal,cache:'no-store'}):Promise.resolve(null)
  ]);
  if(!bookResponse.ok)throw new Error('OKX order book HTTP '+bookResponse.status);
  const body=await bookResponse.json(),row=body?.code==='0'&&Array.isArray(body?.data)?body.data[0]:null;
  if(!row)throw new Error(body?.msg||'Malformed OKX order book response');
  const parsed=validateOrderBookLevels(row.bids,row.asks);if(!parsed.valid)throw new Error('OKX order book failed integrity validation');
  let multiplier=1;
  if(market==='FUTURES'){
   if(!instrumentResponse?.ok)throw new Error('OKX contract metadata unavailable; refusing to misstate contract depth.');
   const meta=await instrumentResponse.json(),instrument=meta?.code==='0'&&Array.isArray(meta?.data)?meta.data[0]:null,ctVal=n(instrument?.ctVal);
   if(!instrument||instrument.state!=='live'||instrument.ctType!=='linear'||instrument.settleCcy!=='USDT'||ctVal===null||ctVal<=0)throw new Error('OKX linear USDT contract metadata failed validation.');
   multiplier=ctVal;
  }
  const convert=(levels:typeof parsed.bids)=>levels.map(level=>{const quantity=level.quantity*multiplier,value=level.price*quantity;return{price:level.price,quantity,value}});
  const bids=convert(parsed.bids),asks=convert(parsed.asks),buyValue=bids.reduce((s,x)=>s+x.value,0),sellValue=asks.reduce((s,x)=>s+x.value,0),total=buyValue+sellValue;
  if(!Number.isFinite(total)||total<=0)throw new Error('OKX aggregate depth is invalid');
  const buyPct=buyValue/total*100;
  return NextResponse.json({symbol,bids,asks,buyValue,sellValue,buyPct,sellPct:100-buyPct,imbalance:(buyValue-sellValue)/total*100,latencyMs:Math.round(performance.now()-started),providerTime:row.ts,sequenceId:row.seqId,source:'OKX V5',marketType:market,quantityUnit:market==='FUTURES'?'base asset equivalent':'base asset',fetchedAt:new Date().toISOString(),dataValid:true},{headers:{'Cache-Control':'no-store','X-Data-Quality':'validated'}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'OKX order book unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}finally{clearTimeout(timer)}
}
