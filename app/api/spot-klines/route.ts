import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
import { validateFuturesKlineRows } from '@/lib/market-feed-validation';

export const dynamic = 'force-dynamic';
const ALLOWED_INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'spot-market-klines', 120);
  if (!rate.allowed) return NextResponse.json({error:'Too many requests.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const symbol=(request.nextUrl.searchParams.get('symbol')||'BTCUSDT').toUpperCase();
  const interval=request.nextUrl.searchParams.get('interval')||'15m';
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json({error:'Invalid symbol.'},{status:400});
  if(!ALLOWED_INTERVALS.has(interval)) return NextResponse.json({error:'Unsupported interval.'},{status:400});
  const rawLimit=Number(request.nextUrl.searchParams.get('limit')||200);
  const limit=Math.min(500,Math.max(50,Number.isFinite(rawLimit)?Math.floor(rawLimit):200));
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),3500);
  try{
    const response=await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`,{signal:controller.signal,cache:'no-store',headers:{accept:'application/json'}});
    if(!response.ok) throw new Error(`Spot candles provider returned HTTP ${response.status}.`);
    const rows:any=await response.json();
    const normalized=Array.isArray(rows)?rows.map((x:any[])=>({time:Number(x[0]),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5]),trades:Number(x[8]),quoteVolume:Number(x[7]),takerBuyQuoteVolume:Number(x[10])})):null;
    const valid=normalized?.filter((c:any)=>[c.time,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&c.time>0&&c.open>0&&c.high>=Math.max(c.open,c.close,c.low)&&c.low<=Math.min(c.open,c.close)&&c.volume>=0)||[];
    if(!valid.length)return NextResponse.json({error:'No valid Spot candles.',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});
    return NextResponse.json({symbol,interval,candles:valid,source:'Binance Spot',marketType:'SPOT',fetchedAt:new Date().toISOString(),dataValid:true},{headers:{'Cache-Control':'no-store','X-Data-Quality':'valid'}});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Spot candles unavailable',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}})}
  finally{clearTimeout(timer)}
}