import {NextResponse} from 'next/server';
import {checkLearningWriteAccess} from '@/lib/learning-auth';
import {runBacktest,validateLearningResult,type LearningCandle} from '@/lib/learning-lab';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
export async function POST(req:Request){
 const rate=consumeRateLimit(req,'learning-lab-backtest',3);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 const access=checkLearningWriteAccess(req);
 if(!access.allowed)return NextResponse.json({ok:false,error:access.configured?'Unauthorized':'Learning write token is not configured.'},{status:access.configured?401:503});
 try{
  const parsed=await readBoundedJsonBody<Record<string,any>>(req,2_000_000);if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const body=parsed.value;
  const candles=Array.isArray(body?.candles)?body.candles.map((c:any)=>({timestamp:Number(c.timestamp),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close)})):[] as LearningCandle[];
  if(candles.length<30||candles.length>10_000)return NextResponse.json({ok:false,error:'Between 30 and 10000 candles are required.'},{status:400});
  if(!candles.every((c:any)=>Number.isFinite(c.timestamp)&&Number.isFinite(c.open)&&Number.isFinite(c.high)&&Number.isFinite(c.low)&&Number.isFinite(c.close)&&c.open>0&&c.low>0&&c.high>=c.low&&c.close>=c.low&&c.close<=c.high))return NextResponse.json({ok:false,error:'Invalid candle values.'},{status:400});
  const signals=Array.isArray(body?.signals)?body.signals.map((s:any)=>({index:Number(s.index),direction:(s.direction==='SHORT'?'SHORT':'LONG') as 'LONG'|'SHORT',confidence:Number(s.confidence)||0,horizonBars:Number(s.horizonBars)||1})): [];
  if(signals.length>10_000)return NextResponse.json({ok:false,error:'At most 10000 signals are allowed.'},{status:400});
  const feeBps=Number(body?.feeBps??10),slippageBps=Number(body?.slippageBps??5);
  if(!Number.isFinite(feeBps)||feeBps<0||feeBps>500||!Number.isFinite(slippageBps)||slippageBps<0||slippageBps>500)return NextResponse.json({ok:false,error:'Invalid fee or slippage assumptions.'},{status:400});
  const result=runBacktest({candles,signals,feeBps,slippageBps});
  return NextResponse.json({ok:true,result,evaluation:validateLearningResult(result)});
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Invalid backtest request'},{status:400});}
}
