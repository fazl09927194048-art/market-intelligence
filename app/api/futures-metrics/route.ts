import {consumeRateLimit} from '@/lib/request-guard';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
function num(v:unknown){const x=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;return Number.isFinite(x)?x:null;}
export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'futures-market-metrics',60);
 if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const exchange=(request.nextUrl.searchParams.get('exchange')||'BINANCE').toUpperCase(),symbol=(request.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase();
 if(!['BINANCE','TOOBIT','BYBIT','OKX'].includes(exchange)||!(/^[A-Z0-9-]{2,32}$/.test(symbol)))return NextResponse.json({error:'Invalid exchange or symbol.'},{status:400});
 if((exchange==='TOOBIT'&&!symbol.includes('-'))||(exchange==='OKX'&&!symbol.endsWith('-USDT-SWAP'))||(['BINANCE','BYBIT'].includes(exchange)&&symbol.includes('-')))return NextResponse.json({error:'Symbol format does not match the selected exchange.'},{status:400});
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4500);
 try{
  let fundingRate:number|null=null,nextFundingTime:number|null=null,markPrice:number|null=null,indexPrice:number|null=null,openInterest:number|null=null,longAccountRatio:number|null=null,shortAccountRatio:number|null=null,longShortRatio:number|null=null,longShortUpdatedAt:number|null=null;
  if(exchange==='BINANCE'){
   const [pr,oi]=await Promise.all([fetch('https://fapi.binance.com/fapi/v1/premiumIndex?symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'}),fetch('https://fapi.binance.com/fapi/v1/openInterest?symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'})]);
   if(!pr.ok||!oi.ok)throw new Error('Binance Futures metrics unavailable.');
   const [p,o]=await Promise.all([pr.json(),oi.json()]);
   fundingRate=num(p.lastFundingRate);nextFundingTime=num(p.nextFundingTime);markPrice=num(p.markPrice);indexPrice=num(p.indexPrice);openInterest=num(o.openInterest);
  }else if(exchange==='TOOBIT'){
   const [fr,mr,or]=await Promise.all([
    fetch('https://api.toobit.com/api/v1/futures/fundingRate?symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'}),
    fetch('https://api.toobit.com/quote/v1/markPrice?symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'}),
    fetch('https://api.toobit.com/quote/v1/openInterest?symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'})
   ]);
   if(!fr.ok||!mr.ok||!or.ok)throw new Error('Toobit Futures metrics unavailable.');
   const [f,m,o]=await Promise.all([fr.json(),mr.json(),or.json()]);
   const funding=Array.isArray(f)?f.find((x:any)=>x?.symbol===symbol):f;
   const interest=Array.isArray(o?.openInterestList)?o.openInterestList.find((x:any)=>x?.symbol===symbol):null;
   fundingRate=num(funding?.rate);nextFundingTime=num(funding?.nextFundingTime);markPrice=num(m?.price);openInterest=num(interest?.size);
  }else if(exchange==='BYBIT'){
   const [response,ratioResponse]=await Promise.all([
    fetch('https://api.bybit.com/v5/market/tickers?category=linear&symbol='+encodeURIComponent(symbol),{signal:controller.signal,cache:'no-store'}),
    fetch('https://api.bybit.com/v5/market/account-ratio?category=linear&symbol='+encodeURIComponent(symbol)+'&period=5min&limit=1',{signal:controller.signal,cache:'no-store'}).catch(()=>null)
   ]);
   if(!response.ok)throw new Error('Bybit Futures metrics HTTP '+response.status);
   const payload=await response.json(),row=payload?.retCode===0&&Array.isArray(payload?.result?.list)?payload.result.list[0]:null;
   if(!row)throw new Error(payload?.retMsg||'Bybit returned no Futures metrics');
   fundingRate=num(row.fundingRate);nextFundingTime=num(row.nextFundingTime);markPrice=num(row.markPrice);indexPrice=num(row.indexPrice);openInterest=num(row.openInterest);
   if(ratioResponse?.ok){try{const ratioPayload=await ratioResponse.json(),ratioRow=ratioPayload?.retCode===0&&Array.isArray(ratioPayload?.result?.list)?ratioPayload.result.list[0]:null;const buy=num(ratioRow?.buyRatio),sell=num(ratioRow?.sellRatio),stamp=num(ratioRow?.timestamp);if(buy!==null&&sell!==null&&buy>0&&sell>0&&buy<=1&&sell<=1&&Math.abs(buy+sell-1)<=0.02&&stamp!==null&&Number.isSafeInteger(stamp)&&stamp>0&&stamp<=Date.now()+30000&&Date.now()-stamp<=15*60*1000){longAccountRatio=buy;shortAccountRatio=sell;longShortRatio=buy/sell;longShortUpdatedAt=stamp;}}catch{}}
  }else if(exchange==='OKX'){
   const base='https://eea.okx.com/api/v5',indexId=symbol.replace(/-SWAP$/,'');
   const [fr,mr,or,ir]=await Promise.all([
    fetch(base+'/public/funding-rate?'+new URLSearchParams({instId:symbol}),{signal:controller.signal,cache:'no-store'}),
    fetch(base+'/public/mark-price?'+new URLSearchParams({instType:'SWAP',instId:symbol}),{signal:controller.signal,cache:'no-store'}),
    fetch(base+'/public/open-interest?'+new URLSearchParams({instType:'SWAP',instId:symbol}),{signal:controller.signal,cache:'no-store'}),
    fetch(base+'/market/index-tickers?'+new URLSearchParams({instId:indexId}),{signal:controller.signal,cache:'no-store'}).catch(()=>null)
   ]);
   if(!fr.ok||!mr.ok||!or.ok)throw new Error('OKX Futures metrics unavailable.');
   const [fundingBody,markBody,oiBody]=await Promise.all([fr.json(),mr.json(),or.json()]);
   const funding=fundingBody?.code==='0'&&Array.isArray(fundingBody?.data)?fundingBody.data[0]:null;
   const mark=markBody?.code==='0'&&Array.isArray(markBody?.data)?markBody.data[0]:null;
   const interest=oiBody?.code==='0'&&Array.isArray(oiBody?.data)?oiBody.data.find((x:any)=>x?.instId===symbol):null;
   if(!funding||!mark||!interest)throw new Error('OKX returned incomplete Futures metrics.');
   fundingRate=num(funding.fundingRate);nextFundingTime=num(funding.nextFundingTime);markPrice=num(mark.markPx);openInterest=num(interest.oiCcy??interest.oi);
   if(ir?.ok){try{const indexBody=await ir.json(),index=indexBody?.code==='0'&&Array.isArray(indexBody?.data)?indexBody.data[0]:null;indexPrice=num(index?.idxPx)}catch{}}
  }
  const valid=fundingRate!==null&&markPrice!==null&&markPrice>0&&openInterest!==null&&openInterest>=0;
  if(!valid)throw new Error('Futures metrics response failed validation.');
  return NextResponse.json({exchange,symbol,fundingRate,nextFundingTime,markPrice,indexPrice,openInterest,longAccountRatio,shortAccountRatio,longShortRatio,longShortUpdatedAt,source:exchange,dataValid:true,fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store','X-Data-Quality':'validated'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Futures metrics unavailable.',exchange,symbol,dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});}
 finally{clearTimeout(timer);}
}