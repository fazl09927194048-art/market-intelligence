import {NextRequest,NextResponse} from 'next/server';
import {consumeRateLimit} from '@/lib/request-guard';

export const dynamic='force-dynamic';
const BASE='https://fapi.binance.com';
const SPOT='https://api.binance.com';
type ExchangeSymbol={symbol:string;status:string;quoteAsset:string;contractType?:string;isSpotTradingAllowed?:boolean};
type Ticker={symbol:string,lastPrice:string,priceChangePercent:string,quoteVolume:string,highPrice:string,lowPrice:string,count:string};

export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'market-universe',30);
 if(!rate.allowed)return NextResponse.json({error:'Too many market-universe requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const market=(request.nextUrl.searchParams.get('market')||'futures').toLowerCase();
 if(market!=='futures'&&market!=='spot')return NextResponse.json({error:'market must be futures or spot'},{status:400});
 const requested=Number(request.nextUrl.searchParams.get('limit')||200);
 const limit=Math.min(200,Math.max(20,Number.isFinite(requested)?Math.floor(requested):200));
 const root=market==='futures'?BASE:SPOT;
 const infoUrl=market==='futures'?root+'/fapi/v1/exchangeInfo':root+'/api/v3/exchangeInfo';
 const tickerUrl=market==='futures'?root+'/fapi/v1/ticker/24hr':root+'/api/v3/ticker/24hr';
 try{
  const [ir,tr]=await Promise.all([
   fetch(infoUrl,{cache:'no-store',signal:AbortSignal.timeout(5000),headers:{accept:'application/json'}}),
   fetch(tickerUrl,{cache:'no-store',signal:AbortSignal.timeout(5000),headers:{accept:'application/json'}}),
  ]);
  if(!ir.ok||!tr.ok)throw new Error('Exchange market catalogue is temporarily unavailable.');
  const info=await ir.json() as {symbols?:ExchangeSymbol[]};
  const tickers=await tr.json() as Ticker[];
  if(!Array.isArray(info.symbols)||!Array.isArray(tickers))throw new Error('Exchange returned an invalid market catalogue.');
  const bySymbol=new Map(tickers.map(t=>[t.symbol,t]));
  const markets=info.symbols.filter(s=>s.status==='TRADING'&&s.quoteAsset==='USDT'&&(market==='futures'?s.contractType==='PERPETUAL':s.isSpotTradingAllowed!==false))
   .map(s=>{const t=bySymbol.get(s.symbol);if(!t)return null;const price=Number(t.lastPrice),change24h=Number(t.priceChangePercent),quoteVolume=Number(t.quoteVolume),high24h=Number(t.highPrice),low24h=Number(t.lowPrice);if(!(price>0)||![change24h,quoteVolume,high24h,low24h].every(Number.isFinite))return null;return{symbol:s.symbol,baseAsset:s.symbol.slice(0,-4),quoteAsset:'USDT',price,change24h,quoteVolume,high24h,low24h,trades:Number(t.count)||0,marketType:market.toUpperCase(),source:market==='futures'?'Binance USD-M Futures REST 24h':'Binance Spot REST 24h',quality:'LIVE'};})
   .filter((x):x is NonNullable<typeof x>=>x!==null)
   .sort((a,b)=>b.quoteVolume-a.quoteVolume).slice(0,limit);
  return NextResponse.json({ok:true,market:market.toUpperCase(),count:markets.length,markets,source:market==='futures'?'Binance USD-M Futures':'Binance Spot',fetchedAt:new Date().toISOString(),dataValid:markets.length>0},{headers:{'Cache-Control':'no-store','X-Data-Quality':'live'}});
 }catch(error){return NextResponse.json({ok:false,market:market.toUpperCase(),markets:[],dataValid:false,error:error instanceof Error?error.message:'Market catalogue unavailable',fetchedAt:new Date().toISOString()},{status:503,headers:{'Cache-Control':'no-store'}})}
}
