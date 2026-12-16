import { NextRequest, NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { analyzeTechnical } from '@/lib/technical';
import { runAnalystBrain } from '@/lib/analyst-brain';
import { synthesizeFamilyConsensus } from '@/lib/dro-cognitive-core/family-consensus';
import { buildMarketEvidencePacket, applyAnalystEvidenceContracts } from '@/lib/dro-cognitive-core/market-evidence-adapter';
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
  const news=enrichNews([]);
  const rawOpinions=await runAnalystBrain(data,technical,news,interval);
  const evidencePacket=buildMarketEvidencePacket({data,technical,news,scenarios:[],symbol,timeframe:interval});
  const readiness=applyAnalystEvidenceContracts(rawOpinions,evidencePacket);
  const validFuturesPrice=typeof data.futures.price==='number'&&Number.isFinite(data.futures.price)&&data.futures.price>0;
  const dataValid=validFuturesPrice&&candles.length>=50&&
   data.sourceHealth['Binance Futures Price']==='healthy'&&
   data.sourceHealth['Binance Futures OHLCV']==='healthy';
  return NextResponse.json({
   symbol,interval,analysts:readiness.opinions,
   consensus:synthesizeFamilyConsensus(readiness.eligible),
   analystsReady:readiness.eligible.length,analystsNoData:readiness.noDataCount,
   evidencePacket,dataValid,dataQuality:technical.confidence,
   sourceHealth:data.sourceHealth,
   warnings:[...data.warnings,...technical.warnings,...evidencePacket.warnings],
  },{status:dataValid?200:503,headers:{'Cache-Control':'no-store'}});
 }catch(error){ return NextResponse.json({error:error instanceof Error?error.message:'Analyst engine failed',dataValid:false},{status:503,headers:{'Cache-Control':'no-store'}}); }
}
