import { NextRequest, NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { runBacktest } from '@/lib/backtest';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';
const INTERVALS=new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
export async function GET(request: NextRequest) {
  const guard=consumeRateLimit(request,'backtest-read',8);
  if(!guard.allowed)return NextResponse.json({error:'RATE_LIMITED',dataValid:false},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
  const q = new URL(request.url).searchParams;
  const symbol=(q.get('symbol')??'BTCUSDT').trim().toUpperCase();
  const interval=q.get('interval')??'15m';
  const limitRaw=q.get('limit'),limit=limitRaw===null?500:Number(limitRaw);
  const lookaheadRaw=q.get('lookahead'),lookahead=lookaheadRaw===null?12:Number(lookaheadRaw);
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)||!INTERVALS.has(interval)||!Number.isSafeInteger(limit)||limit<80||limit>1000||!Number.isSafeInteger(lookahead)||lookahead<2||lookahead>48)
    return NextResponse.json({error:'Invalid symbol, interval, limit or lookahead',dataValid:false},{status:400,headers:{'Cache-Control':'no-store'}});
  try{
    const data=await getAdvancedMarketData(symbol,interval,limit);
    const candles=data.futures.candles;
    if(candles.length<80)return NextResponse.json({error:'Insufficient USD-M Futures candles for backtest.',dataValid:false,sourceHealth:data.sourceHealth,warnings:[...data.warnings,'Spot data is not substituted into Futures backtests.']},{status:503,headers:{'Cache-Control':'no-store'}});
    return NextResponse.json({symbol:data.symbol,interval,lookahead,result:runBacktest(candles,lookahead),dataValid:true,sourceHealth:data.sourceHealth,warnings:data.warnings},{headers:{'Cache-Control':'no-store'}});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Backtest failed safely',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}});}
}
