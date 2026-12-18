import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
export const dynamic='force-dynamic';
type MarketType='SPOT'|'FUTURES';type Exchange='BINANCE'|'TOOBIT'|'BYBIT'|'OKX';
type MarketRow={symbol:string;name:string;baseAsset:string;quoteAsset:string;price:number;change24h:number;volume24h:number;high24h:number;low24h:number;source:string;marketType:MarketType;exchange:Exchange;quality:'live'};
const TIMEOUT_MS=7000,CACHE_MS=10000;
const cache=new Map<string,{at:number;markets:MarketRow[]}>();
function num(v:unknown):number|null{const n=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;return Number.isFinite(n)?n:null;}
export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'exchange-markets-universe',30);
 if(!rate.allowed)return NextResponse.json({error:'Too many market-universe requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const marketType=(request.nextUrl.searchParams.get('type')||'FUTURES').toUpperCase() as MarketType;
 const exchange=(request.nextUrl.searchParams.get('exchange')||'BINANCE').toUpperCase() as Exchange;
 if(!['SPOT','FUTURES'].includes(marketType)||!['BINANCE','TOOBIT','BYBIT','OKX'].includes(exchange))return NextResponse.json({error:'Unsupported exchange or market type.'},{status:400});
 const key=exchange+':'+marketType,now=Date.now(),cached=cache.get(key);
 if(cached&&now-cached.at<=CACHE_MS)return NextResponse.json({markets:cached.markets,count:cached.markets.length,exchange,marketType,dataValid:true,cached:true,fetchedAt:new Date(cached.at).toISOString()},{headers:{'Cache-Control':'no-store'}});
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),TIMEOUT_MS);
 try{
  let markets:MarketRow[]=[];
  if(exchange==='BINANCE'){
   const base=marketType==='SPOT'?'https://data-api.binance.vision/api/v3':'https://fapi.binance.com/fapi/v1';
   const [ir,tr]=await Promise.all([fetch(base+'/exchangeInfo',{signal:controller.signal,cache:'no-store'}),fetch(base+'/ticker/24hr',{signal:controller.signal,cache:'no-store'})]);
   if(!ir.ok||!tr.ok)throw new Error('Binance market catalogue is temporarily unavailable.');
   const [info,tickers]=await Promise.all([ir.json(),tr.json()]);
   if(!Array.isArray(info?.symbols)||!Array.isArray(tickers))throw new Error('Malformed Binance exchange catalogue.');
   const tm=new Map<string,any>();for(const t of tickers)if(typeof t?.symbol==='string')tm.set(t.symbol,t);
   for(const item of info.symbols){
    if(item?.status!=='TRADING'||item.quoteAsset!=='USDT'||typeof item.symbol!=='string')continue;
    if(marketType==='SPOT'?item.isSpotTradingAllowed!==true:item.contractType!=='PERPETUAL'||item.marginAsset!=='USDT')continue;
    const t=tm.get(item.symbol);if(!t)continue;
    const price=num(t.lastPrice),change24h=num(t.priceChangePercent),volume24h=num(t.quoteVolume),high24h=num(t.highPrice),low24h=num(t.lowPrice);
    if(price===null||price<=0||change24h===null||volume24h===null||volume24h<0||high24h===null||low24h===null||low24h<=0||high24h<low24h)continue;
    markets.push({symbol:item.symbol,name:item.baseAsset,baseAsset:item.baseAsset,quoteAsset:'USDT',price,change24h,volume24h,high24h,low24h,source:marketType==='SPOT'?'Binance Spot':'Binance USD-M Futures',marketType,exchange,quality:'live'});
   }
  }else if(exchange==='BYBIT'){
   const base='https://api.bybit.com/v5/market',category=marketType==='SPOT'?'spot':'linear';
   const [tickerResponse,instruments]=await Promise.all([
    fetch(base+'/tickers?category='+category,{signal:controller.signal,cache:'no-store'}),
    (async()=>{
     const all:any[]=[];let cursor='';
     for(let page=0;page<20;page++){
      const params=new URLSearchParams({category,status:'Trading'});if(marketType==='FUTURES')params.set('limit','1000');if(cursor)params.set('cursor',cursor);
      const response=await fetch(base+'/instruments-info?'+params.toString(),{signal:controller.signal,cache:'no-store'});
      if(!response.ok)throw new Error('Bybit instrument catalogue HTTP '+response.status);
      const payload=await response.json();if(payload?.retCode!==0||!Array.isArray(payload?.result?.list))throw new Error(payload?.retMsg||'Malformed Bybit instruments response');
      all.push(...payload.result.list);cursor=String(payload.result.nextPageCursor||'');if(!cursor||marketType==='SPOT')break;
     }
     return all;
    })()
   ]);
   if(!tickerResponse.ok)throw new Error('Bybit ticker feed HTTP '+tickerResponse.status);
   const tickerBody=await tickerResponse.json();if(tickerBody?.retCode!==0||!Array.isArray(tickerBody?.result?.list))throw new Error(tickerBody?.retMsg||'Malformed Bybit ticker response');
   const tm=new Map<string,any>();for(const t of tickerBody.result.list)if(typeof t?.symbol==='string')tm.set(t.symbol,t);
   for(const item of instruments){
    if(item?.status!=='Trading'||item.quoteCoin!=='USDT'||typeof item.symbol!=='string')continue;
    if(marketType==='SPOT'?item.symbol.endsWith('USDT')!==true:item.contractType!=='LinearPerpetual'||item.settleCoin!=='USDT')continue;
    const t=tm.get(item.symbol);if(!t)continue;
    const price=num(t.lastPrice),changeRaw=num(t.price24hPcnt),volumeRaw=num(marketType==='SPOT'?t.turnover24h:t.turnover24h),high24h=num(t.highPrice24h),low24h=num(t.lowPrice24h);
    if(price===null||price<=0||changeRaw===null||volumeRaw===null||volumeRaw<0||high24h===null||low24h===null||low24h<=0||high24h<low24h)continue;
    const volume24h=volumeRaw;
    markets.push({symbol:item.symbol,name:String(item.baseCoin||item.baseAsset||item.symbol.replace(/USDT$/,'')),baseAsset:String(item.baseCoin||item.baseAsset||''),quoteAsset:'USDT',price,change24h:changeRaw*100,volume24h,high24h,low24h,source:marketType==='SPOT'?'Bybit Spot':'Bybit USDT Linear Perpetual',marketType,exchange,quality:'live'});
   }
  }else if(exchange==='OKX'){
   const base='https://eea.okx.com/api/v5',instType=marketType==='SPOT'?'SPOT':'SWAP';
   const [ir,tr]=await Promise.all([
    fetch(base+'/public/instruments?'+new URLSearchParams({instType}),{signal:controller.signal,cache:'no-store'}),
    fetch(base+'/market/tickers?'+new URLSearchParams({instType}),{signal:controller.signal,cache:'no-store'})
   ]);
   if(!ir.ok||!tr.ok)throw new Error('OKX market catalogue is temporarily unavailable.');
   const [info,tickers]=await Promise.all([ir.json(),tr.json()]);
   if(info?.code!=='0'||tickers?.code!=='0'||!Array.isArray(info?.data)||!Array.isArray(tickers?.data))throw new Error(info?.msg||tickers?.msg||'Malformed OKX market catalogue.');
   const tm=new Map<string,any>();for(const t of tickers.data)if(typeof t?.instId==='string')tm.set(t.instId,t);
   for(const item of info.data){
    if(item?.state!=='live'||typeof item.instId!=='string')continue;
    if(marketType==='SPOT'?(item.quoteCcy!=='USDT'||!item.instId.endsWith('-USDT')):(item.ctType!=='linear'||item.settleCcy!=='USDT'||!item.instId.endsWith('-USDT-SWAP')))continue;
    const t=tm.get(item.instId);if(!t)continue;
    const price=num(t.last),open=num(t.open24h),volumeRaw=num(t.volCcy24h),high24h=num(t.high24h),low24h=num(t.low24h);
    if(price===null||price<=0||open===null||open<=0||volumeRaw===null||volumeRaw<0||high24h===null||low24h===null||low24h<=0||high24h<low24h)continue;
    const change24h=(price/open-1)*100,baseAsset=String(item.baseCcy||item.ctValCcy||item.uly?.split('-')[0]||item.instId.split('-')[0]),volume24h=marketType==='SPOT'?volumeRaw:volumeRaw*price;
    if(!Number.isFinite(change24h)||!Number.isFinite(volume24h))continue;
    markets.push({symbol:item.instId,name:baseAsset,baseAsset,quoteAsset:'USDT',price,change24h,volume24h,high24h,low24h,source:marketType==='SPOT'?'OKX Spot':'OKX USDT Linear Swap',marketType,exchange,quality:'live'});
   }
  }else{
   const base='https://api.toobit.com';
   const [ir,tr]=await Promise.all([fetch(base+'/api/v1/exchangeInfo',{signal:controller.signal,cache:'no-store'}),fetch(base+(marketType==='SPOT'?'/quote/v1/ticker/24hr':'/quote/v1/contract/ticker/24hr'),{signal:controller.signal,cache:'no-store'})]);
   if(!ir.ok||!tr.ok)throw new Error('Toobit market catalogue is temporarily unavailable.');
   const [info,tickers]=await Promise.all([ir.json(),tr.json()]);
   const instruments=marketType==='SPOT'?info?.symbols:info?.contracts;
   if(!Array.isArray(instruments)||!Array.isArray(tickers))throw new Error('Malformed Toobit exchange catalogue.');
   const tm=new Map<string,any>();for(const t of tickers)if(typeof t?.s==='string')tm.set(t.s,t);
   for(const item of instruments){
    if(item?.status!=='TRADING'||item.quoteAsset!=='USDT'||typeof item.symbol!=='string')continue;
    if(marketType==='FUTURES'&&(item.inverse!==false||!item.symbol.endsWith('-SWAP-USDT')))continue;
    const t=tm.get(item.symbol);if(!t)continue;
    const price=num(t.c),change24h=num(t.pcp),volume24h=num(t.qv),high24h=num(t.h),low24h=num(t.l);
    if(price===null||price<=0||change24h===null||volume24h===null||volume24h<0||high24h===null||low24h===null||low24h<=0||high24h<low24h)continue;
    const baseAsset=marketType==='SPOT'?String(item.baseAsset||item.symbol.replace(/USDT$/,'')):String(item.underlying||item.index||item.symbol.split('-')[0]);
    markets.push({symbol:item.symbol,name:baseAsset,baseAsset,quoteAsset:'USDT',price,change24h,volume24h,high24h,low24h,source:marketType==='SPOT'?'Toobit Spot':'Toobit USDT-M Perpetual',marketType,exchange,quality:'live'});
   }
  }
  markets.sort((a,b)=>b.volume24h-a.volume24h);
  if(!markets.length)throw new Error('No valid tradable USDT markets were returned.');
  cache.set(key,{at:now,markets});
  return NextResponse.json({markets,count:markets.length,exchange,marketType,quoteAsset:'USDT',dataValid:true,cached:false,fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store','X-Data-Quality':'validated'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Exchange market catalogue unavailable.',markets:[],count:0,exchange,marketType,dataValid:false},{status:503,headers:{'Cache-Control':'no-store','X-Data-Quality':'unavailable'}});}
 finally{clearTimeout(timer);}
}