import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges,getTradingRisk} from '@/lib/exchange/db';
import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'trading-status',20);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 try{
  const userId=await getSessionUserId(),risk=await getTradingRisk(userId),xs=await listExchanges(userId);
  const mode=String(risk.execution_mode||'PAPER').toUpperCase();
  const liveLock=process.env.FLI_LIVE_TRADING_ENABLED==='true';
  const autonomous=Boolean(risk.autonomous_enabled);
  const emergencyStop=Boolean(risk.emergency_stop);
  const hasTradingExchange=xs.some((x:any)=>Boolean(x.permissions?.trading));
  const warnings:string[]=[];
  if(emergencyStop)warnings.push('Emergency stop is active; new entries are blocked.');
  if(!hasTradingExchange)warnings.push('No connected exchange with trading permission is available.');
  if(mode==='AUTONOMOUS'&&!liveLock)warnings.push('Server-side live trading lock is disabled.');
  if(mode==='AUTONOMOUS'&&!autonomous)warnings.push('Autonomous execution is disabled in risk settings.');
  const canSubmitLive=mode==='AUTONOMOUS'&&liveLock&&autonomous&&!emergencyStop&&hasTradingExchange;
  const engineState=canSubmitLive?'LIVE_GATE_OPEN':mode==='CONFIRM'?'CONFIRM_PREVIEW_ONLY':mode==='PAPER'?'PAPER_READY':'LIVE_LOCKED';
  return NextResponse.json({ok:true,tradingEngine:engineState,canSubmitLive,liveServerLock:liveLock,emergencyStop,risk,exchanges:xs,warnings},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Status unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}
}
