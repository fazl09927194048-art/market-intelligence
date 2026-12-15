import { NextRequest, NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { analyzeTechnical } from '@/lib/technical';
import { runAnalystBrain, synthesizeOpinions } from '@/lib/analyst-brain';
import { enrichNews } from '@/lib/news-intelligence';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic='force-dynamic';
const INTERVALS=new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
export async function GET(request:NextRequest){
 const guard=consumeRateLimit(request,'analyst-engine',12);
 if(!guard.allowed)return NextResponse.json({error:'RATE_LIMITED',dataValid:false},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
 const q=new URL(request.url).searchParams;
 const symbol=(q.get('symbol')??'BTCUSDT').trim().toUpperCase();
 const interval=q.get('interval')??'15m';
 if(!/^[A-Z0-9]{2,20}$/.test(symbol)||!INTERVALS.has(interval))return NextResponse.json({error:'Invalid symbol or interval',dataValid:false},{status:400,headers:{'Cache-Control':'no-store'}});
 try{
  const data=await getAdvancedMarketData(symbol,interval,200);
  const candles=data.futures.candles;
  if(candles.length<50||!data.futures.orderBook.bids.length||!data.futures.orderBook.asks.length)return NextResponse.json({symbol,interval,analysts:[],consensus:null,dataValid:false,dataQuality:0,sourceHealth:data.sourceHealth,warnings:[...data.warnings,'Insufficient USD-M Futures candles or order-book data. Spot data is not substituted.']},{status:503,headers:{'Cache-Control':'no-store'}});
  const technical=analyzeTechnical(candles,data.futures.orderBook.bids,data.futures.orderBook.asks);
  const opinions=await runAnalystBrain(data,technical,enrichNews([]),interval);
  return NextResponse.json({symbol,interval,analysts:opinions,consensus:synthesizeOpinions(opinions,symbol,undefined,interval),dataValid:true,dataQuality:technical.confidence,sourceHealth:data.sourceHealth,warnings:[...data.warnings,...technical.warnings]},{headers:{'Cache-Control':'no-store'}});
 }catch(error){ return NextResponse.json({error:error instanceof Error?error.message:'Analyst engine failed',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}}); }
}
