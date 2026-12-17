import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
export const dynamic='force-dynamic';
const intervals:Record<string,string>={'1m':'1','3m':'3','5m':'5','15m':'15','30m':'30','1h':'60','2h':'120','4h':'240','6h':'360','12h':'720','1d':'D','1w':'W','1M':'M'};
const intervalMinutes:Record<string,number>={'1':1,'3':3,'5':5,'15':15,'30':30,'60':60,'120':120,'240':240,'360':360,'720':720,'D':1440,'W':10080,'M':43200};
function n(v:unknown){const x=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;return Number.isFinite(x)?x:null}
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'bybit-klines',90);if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const symbol=(req.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase(),market=(req.nextUrl.searchParams.get('market')||'FUTURES').toUpperCase(),interval=req.nextUrl.searchParams.get('interval')||'15m';
 if(!/^[A-Z0-9]{2,24}$/.test(symbol)||!['SPOT','FUTURES'].includes(market)||!intervals[interval])return NextResponse.json({error:'Invalid Bybit market, symbol or interval.'},{status:400});
 const limit=Math.min(1000,Math.max(50,Math.floor(Number(req.nextUrl.searchParams.get('limit')||180))||180)),category=market==='SPOT'?'spot':'linear',end=Date.now(),start=end-60_000*limit*intervalMinutes[intervals[interval]];
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
 try{
  const url='https://api.bybit.com/v5/market/kline?'+new URLSearchParams({category,symbol,interval:intervals[interval],start:String(start),end:String(end),limit:String(limit)});
  const res=await fetch(url,{signal:controller.signal,cache:'no-store'});if(!res.ok)throw new Error('Bybit kline HTTP '+res.status);
  const body=await res.json();if(body?.retCode!==0||!Array.isArray(body?.result?.list))throw new Error(body?.retMsg||'Malformed Bybit kline response');
  const rejected:number[]=[];const rows=body.result.list.map((r:unknown)=>{if(!Array.isArray(r)||r.length<6)return null;const [time,open,high,low,close,volume]=r.map(n);if([time,open,high,low,close,volume].some((x:number|null)=>x===null)||!Number.isSafeInteger(time)||time!<=0||open!<=0||low!<=0||high!<Math.max(open!,close!,low!)||low!>Math.min(open!,close!)||volume!<0){rejected.push(1);return null}return{time,open,high,low,close,volume}}).filter(Boolean).sort((a:any,b:any)=>a.time-b.time);
  if(!rows.length)throw new Error('Bybit returned no valid candles');
  return NextResponse.json({symbol,interval,candles:rows,source:'Bybit V5',marketType:market,dataValid:true,rejectedRows:rejected.length,fetchedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store','X-Data-Quality':rejected.length?'partial':'validated'}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Bybit candles unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}finally{clearTimeout(timer)}
}
