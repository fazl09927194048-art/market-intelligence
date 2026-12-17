import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
type MarketType = 'SPOT' | 'FUTURES';
type MarketRow = { symbol:string; name:string; baseAsset:string; quoteAsset:string; price:number; change24h:number; volume24h:number; high24h:number; low24h:number; source:string; marketType:MarketType; quality:'live' };
const TIMEOUT_MS=6500, CACHE_MS=10_000;
const cache=new Map<MarketType,{at:number;markets:MarketRow[]}>();
function number(value:unknown):number|null { const n=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN; return Number.isFinite(n)?n:null; }
export async function GET(request:NextRequest) {
 const rate=consumeRateLimit(request,'exchange-markets-universe',30);
 if(!rate.allowed)return NextResponse.json({error:'Too many market-universe requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const marketType=(request.nextUrl.searchParams.get('type')||'FUTURES').toUpperCase() as MarketType;
 if(marketType!=='SPOT'&&marketType!=='FUTURES')return NextResponse.json({error:'Market type must be SPOT or FUTURES.'},{status:400});
 const now=Date.now(),cached=cache.get(marketType);
 if(cached&&now-cached.at<=CACHE_MS)return NextResponse.json({markets:cached.markets,count:cached.markets.length,exchange:'Binance',marketType,dataValid:true,cached:true,fetchedAt:new Date(cached.at).toISOString()},{headers:{'Cache-Control':'no-store'}});
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),TIMEOUT_MS);
 try {
  const base=marketType==='SPOT'?'https://data-api.binance.vision/api/v3':'https://fapi.binance.com/fapi/v1';
  const [ir,tr]=await Promise.all([fetch(base+'/exchangeInfo',{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}}),fetch(base+'/ticker/24hr',{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}})]);
  if(!ir.ok||!tr.ok)throw new Error('Binance exchange market catalogue is temporarily unavailable.');
  const [info,tickers]=await Promise.all([ir.json(),tr.json()]);
  if(!info||!Array.isArray(info.symbols)||!Array.isArray(tickers))throw new Error('Malformed Binance exchange catalogue.');
  const tickerMap=new Map<string,Record<string,unknown>>();
  for(const row of tickers)if(row&&typeof row.symbol==='string')tickerMap.set(row.symbol,row);
  const markets:MarketRow[]=[];
  for(const item of info.symbols){
   if(!item||item.status!=='TRADING'||item.quoteAsset!=='USDT'||typeof item.symbol!=='string')continue;
   if(marketType==='SPOT'){if(item.isSpotTradingAllowed!==true)continue;}
   else if(item.contractType!=='PERPETUAL'||item.marginAsset!=='USDT')continue;
   const t=tickerMap.get(item.symbol);if(!t)continue;
   const price=number(t.lastPrice),change24h=number(t.priceChangePercent),volume24h=number(t.quoteVolume),high24h=number(t.highPrice),low24h=number(t.lowPrice);
   if(price===null||price<=0||change24h===null||volume24h===null||volume24h<0||high24h===null||low24h===null||low24h<=0||high24h<low24h)continue;
   markets.push({symbol:item.symbol,name:item.baseAsset,baseAsset:item.baseAsset,quoteAsset:item.quoteAsset,price,change24h,volume24h,high24h,low24h,source:marketType==='SPOT'?'Binance Spot':'Binance USD-M Futures',marketType,quality:'live'});
  }
  markets.sort((a,b)=>b.volume24h-a.volume24h);
  if(!markets.length)throw new Error('No valid tradable USDT markets were returned.');
  cache.set(marketType,{at:now,markets});
  return NextResponse.json({markets,count:markets.length,exchange:'Binance',marketType,quoteAsset:'USDT',dataValid:true,cached:false,fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store','X-Data-Quality':'validated'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Exchange market catalogue unavailable.',markets:[],count:0,exchange:'Binance',marketType,dataValid:false},{status:503,headers:{'Cache-Control':'no-store','X-Data-Quality':'unavailable'}});}
 finally{clearTimeout(timer);}
}