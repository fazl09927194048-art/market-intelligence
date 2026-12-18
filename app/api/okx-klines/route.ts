import {consumeRateLimit} from '@/lib/request-guard';
import {validateOkxKlineRows} from '@/lib/market-feed-validation';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
const BARS:Record<string,string>={'1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1H','4h':'4H','1d':'1D','1w':'1W'};
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'okx-klines',90);
 if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const symbol=(req.nextUrl.searchParams.get('symbol')||'BTC-USDT-SWAP').toUpperCase(),market=(req.nextUrl.searchParams.get('market')||'FUTURES').toUpperCase(),interval=req.nextUrl.searchParams.get('interval')||'15m';
 if(!/^[A-Z0-9-]{3,40}$/.test(symbol)||!['SPOT','FUTURES'].includes(market)||!BARS[interval]||(market==='FUTURES'?!symbol.endsWith('-USDT-SWAP'):!symbol.endsWith('-USDT')||symbol.endsWith('-SWAP')))return NextResponse.json({error:'Invalid OKX symbol, market or interval.'},{status:400});
 const limit=Math.min(300,Math.max(50,Math.floor(Number(req.nextUrl.searchParams.get('limit')||180))||180)),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
 try{
  const url='https://eea.okx.com/api/v5/market/candles?'+new URLSearchParams({instId:symbol,bar:BARS[interval],limit:String(limit)});
  const response=await fetch(url,{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}});
  if(!response.ok)throw new Error('OKX candles HTTP '+response.status);
  const body=await response.json();if(body?.code!=='0'||!Array.isArray(body?.data))throw new Error(body?.msg||'Malformed OKX candles response');
  const validated=validateOkxKlineRows(body.data,interval,market as 'SPOT'|'FUTURES');
  if(!validated.candles.length)throw new Error('OKX returned no valid candles');
  return NextResponse.json({symbol,interval,candles:validated.candles,source:'OKX V5',marketType:market,dataValid:true,rejectedRows:validated.rejected,fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store','X-Data-Quality':validated.rejected?'partial':'validated'}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'OKX candles unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}finally{clearTimeout(timer)}
}
