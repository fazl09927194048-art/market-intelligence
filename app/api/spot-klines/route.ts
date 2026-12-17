import {NextRequest,NextResponse} from 'next/server';
import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
const intervals=new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
export async function GET(request:NextRequest){
 const rate=consumeRateLimit(request,'spot-klines',90);
 if(!rate.allowed)return NextResponse.json({error:'Too many candle requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const symbol=(request.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase(),interval=request.nextUrl.searchParams.get('interval')||'15m';
 if(!/^[A-Z0-9]{2,20}$/.test(symbol)||!intervals.has(interval))return NextResponse.json({error:'Invalid symbol or interval.'},{status:400});
 const n=Number(request.nextUrl.searchParams.get('limit')||500),limit=Math.min(1000,Math.max(50,Number.isFinite(n)?Math.floor(n):500));
 try{
  const r=await fetch('https://api.binance.com/api/v3/klines?symbol='+encodeURIComponent(symbol)+'&interval='+encodeURIComponent(interval)+'&limit='+limit,{cache:'no-store',signal:AbortSignal.timeout(4500),headers:{accept:'application/json'}});
  if(!r.ok)throw new Error('Binance Spot candles HTTP '+r.status);
  const rows=await r.json();
  if(!Array.isArray(rows))throw new Error('Invalid Spot candle payload');
  const candles=rows.map((x:any[])=>({time:Number(x[0]),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5]),trades:Number(x[8])})).filter((x:any)=>[x.time,x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)&&x.open>0&&x.high>=x.low&&x.low>0&&x.close>0);
  if(!candles.length)throw new Error('No valid Spot candles');
  return NextResponse.json({symbol,interval,candles,source:'Binance Spot',marketType:'SPOT',fetchedAt:new Date().toISOString(),dataValid:true},{headers:{'Cache-Control':'no-store','X-Data-Quality':'live'}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Spot candles unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}
}
