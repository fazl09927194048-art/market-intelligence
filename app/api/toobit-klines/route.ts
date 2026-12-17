import {consumeRateLimit} from '@/lib/request-guard';
import {NextRequest,NextResponse} from 'next/server';
export const dynamic='force-dynamic';
const intervals:Record<string,number>={'1m':60_000,'3m':180_000,'5m':300_000,'15m':900_000,'30m':1_800_000,'1h':3_600_000,'2h':7_200_000,'4h':14_400_000,'6h':21_600_000,'8h':28_800_000,'12h':43_200_000,'1d':86_400_000,'3d':259_200_000,'1w':604_800_000};
function n(v:unknown){const x=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;return Number.isFinite(x)?x:null;}
export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'toobit-klines',90);
 if(!rate.allowed)return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const symbol=(request.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase(),interval=request.nextUrl.searchParams.get('interval')||'15m';
 if(!/^[A-Z0-9-]{2,32}$/.test(symbol)||!intervals[interval])return NextResponse.json({error:'Invalid symbol or interval.'},{status:400});
 const limit=Math.min(500,Math.max(50,Math.floor(Number(request.nextUrl.searchParams.get('limit')||180))));
 const end=Date.now(),start=end-intervals[interval]*limit,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5000);
 try{
  const url='https://api.toobit.com/quote/v1/klines?'+new URLSearchParams({symbol,interval,startTime:String(start),endTime:String(end),limit:String(limit)});
  const response=await fetch(url,{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}});
  if(!response.ok)throw new Error('Toobit candle provider returned HTTP '+response.status+'.');
  const raw:unknown=await response.json();if(!Array.isArray(raw))throw new Error('Malformed Toobit candle response.');
  const candles=raw.map((row:any)=>{if(!Array.isArray(row)||row.length<6)return null;const [time,open,high,low,close,volume]=row;const t=n(time),o=n(open),h=n(high),l=n(low),c=n(close),v=n(volume),quoteVolume=n(row[7]),trades=n(row[8]);if(t===null||o===null||h===null||l===null||c===null||v===null||t<=0||o<=0||h<=0||l<=0||c<=0||v<0||h<Math.max(o,c,l)||l>Math.min(o,c,h))return null;return{time:t,open:o,high:h,low:l,close:c,volume:v,quoteVolume:quoteVolume??undefined,trades:trades??undefined};}).filter((x):x is NonNullable<typeof x>=>x!==null);
  const unique=[...new Map(candles.map(c=>[c.time,c])).values()].sort((a,b)=>a.time-b.time);
  if(!unique.length)return NextResponse.json({error:'No valid Toobit candles.',dataValid:false,rejectedRows:raw.length},{status:503,headers:{'Cache-Control':'no-store','X-Data-Quality':'invalid'}});
  return NextResponse.json({symbol,interval,candles:unique,source:'Toobit',marketType:symbol.includes('-SWAP-')?'FUTURES':'SPOT',fetchedAt:new Date().toISOString(),dataValid:true,rejectedRows:raw.length-unique.length},{headers:{'Cache-Control':'no-store','X-Data-Quality':unique.length===raw.length?'valid':'partial'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Toobit candles unavailable.',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});}
 finally{clearTimeout(timer);}
}