function modeWillBeAutonomous(requested:unknown,risk:any){return String(risk.execution_mode||requested||'PAPER').toUpperCase()==='AUTONOMOUS'}
import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import crypto from 'node:crypto';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,ensureExchangeSchema,db,audit,getTradingRisk,withExchangeReconciliationLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {runIntelligenceCycle} from '@/lib/intelligence-loop';
import {calculateDynamicRisk} from '@/lib/dynamic-risk-engine';
import {exchangeManager} from '@/lib/exchange/manager';
import {calculateOrderNotional} from '@/lib/order-pricing';
import {isWithinPositionLimit,orderAddsExposure} from '@/lib/exchange/position-exposure';
export const dynamic='force-dynamic';
function num(v:unknown){const n=Number(v);return Number.isFinite(n)?n:undefined}
function requestedSideForOrder(side:string){return side==='BUY'?'LONG':'SHORT'}
async function postOrderUnlocked(req:NextRequest){
 try{
  if(!isSameOriginRequest(req)) return NextResponse.json({ok:false,error:'Cross-origin trading requests are blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-order',20); if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const userId=await getSessionUserId(); const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,16_384); if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status}); const b=parsed.value;
  const exchangeId=String(b.exchangeId||''), symbol=String(b.symbol||'').toUpperCase(), side=String(b.side||'').toUpperCase(), type=String(b.type||'MARKET').toUpperCase();
  const quantity=num(b.quantity), quoteQuantity=num(b.quoteOrderQty), price=num(b.price);
  if(quantity!==undefined&&quantity>0&&quoteQuantity!==undefined&&quoteQuantity>0) return NextResponse.json({ok:false,error:'Provide either quantity or quoteOrderQty, not both; mixing them can misstate risk and cause exchange rejection.'},{status:400});
  if(!exchangeId||!/^[A-Z0-9]{2,20}$/.test(symbol)||!['BUY','SELL'].includes(side)||!['MARKET','LIMIT'].includes(type)) return NextResponse.json({ok:false,error:'Invalid order parameters.'},{status:400});
  if((quantity===undefined||quantity<=0)&&(quoteQuantity===undefined||quoteQuantity<=0)) return NextResponse.json({ok:false,error:'A positive quantity or quoteOrderQty is required.'},{status:400});
  if(type==='LIMIT'&&(price===undefined||price<=0)) return NextResponse.json({ok:false,error:'A valid limit price is required.'},{status:400});
  const risk=await getTradingRisk(userId);
  // DRO autonomous execution must be backed by a fresh intelligence cycle, not a raw signal.
  let droGuard:any=null; let intelligence:any=null;
  if(modeWillBeAutonomous(b.executionMode, risk)) {
   const cycle=await runIntelligenceCycle(symbol, String(b.interval||'15m')); intelligence=cycle;
   const plan=cycle.tradePlan;
   const requestedSide=side==='BUY'?'LONG':'SHORT';
   const confidence=Number(plan?.confidence||0);
   const rr=Number(plan?.riskReward||0);
   const entry=Number(plan?.entry);
   const stop=Number(plan?.stopLoss);
   const tp=Number(plan?.takeProfit);
   const validNumbers=[entry,stop,tp].every(Number.isFinite);
   const sideMatch=String(plan?.side||'NO TRADE')===requestedSide;
   const generatedAt=Date.parse(String(cycle.generatedAt||''));
   const ageMs=Date.now()-generatedAt;
   const fresh=Number.isFinite(generatedAt)&&ageMs>=-30000&&ageMs<=120000;
   const minConfidence=65;
   const minRR=1.5;
   if(!fresh||!cycle.dataValid||plan?.status!=='SIGNAL'||!plan?.invalidation||!sideMatch||!validNumbers||confidence<minConfidence||rr<minRR) {
    return NextResponse.json({ok:false,error:'DRO TRADE GUARD BLOCKED THE ORDER: fresh multi-factor confirmation, valid SL/TP, direction match, data validity, confidence and risk/reward requirements were not satisfied.',droGuard:{status:'BLOCKED',confidence,requiredConfidence:minConfidence,riskReward:rr,requiredRiskReward:minRR,sideMatch,validNumbers,fresh,dataValid:Boolean(cycle.dataValid),planStatus:plan?.status||'UNKNOWN'}},{status:409});
   }
   const stopDistance=Math.abs(entry-stop);
   const estimatedQty=quantity??(quoteQuantity!/entry);
   const estimatedRisk=estimatedQty*stopDistance;
   if(!Number.isFinite(estimatedRisk)||estimatedRisk<=0||estimatedRisk>Number(risk.max_daily_loss_usd)) {
    return NextResponse.json({ok:false,error:'DRO TRADE GUARD BLOCKED THE ORDER: estimated stop-loss risk exceeds the configured daily loss limit.',droGuard:{status:'BLOCKED',estimatedRisk,maxDailyLoss:Number(risk.max_daily_loss_usd)}},{status:403});
   }
   droGuard={status:'PASSED',cycleId:cycle.cycleId,strategyVersion:cycle.strategyVersion??'baseline-unversioned',confidence,riskReward:rr,entry,stopLoss:stop,takeProfit:tp,estimatedRisk,requiredConfidence:minConfidence,requiredRiskReward:minRR};
  }
  if(risk.emergency_stop) return NextResponse.json({ok:false,error:'Emergency stop is active.'},{status:423});
  const mode=String(risk.execution_mode||'PAPER').toUpperCase();
  if(!['PAPER','CONFIRM','AUTONOMOUS'].includes(mode)) return NextResponse.json({ok:false,error:'Invalid execution mode.'},{status:500});
  if(Array.isArray(risk.allowed_symbols)&&risk.allowed_symbols.length&&!risk.allowed_symbols.includes(symbol)) return NextResponse.json({ok:false,error:'Symbol is blocked by the active risk policy.'},{status:403});
  const x=await getExchange(userId,exchangeId);
  const accountType=String(x.record.account_type||'SPOT').toUpperCase();
  if(accountType==='FUTURES' && (quoteQuantity!==undefined || quantity===undefined)) return NextResponse.json({ok:false,error:'Futures orders require an explicit base-asset quantity; quoteOrderQty is Spot-only.'},{status:400});
  if(droGuard && requestedSideForOrder(side)==='SHORT' && accountType!=='FUTURES') return NextResponse.json({ok:false,error:'Opening a short requires a Futures connection. Spot SELL orders only sell owned assets.',droGuard:{status:'BLOCKED',reason:'SPOT_ADAPTER_DOES_NOT_SUPPORT_SHORTS'}},{status:409});
  if(accountType==='FUTURES'){
   const leverage=num(b.leverage);
   if(leverage===undefined||!Number.isInteger(leverage)||leverage<1||leverage>Number(risk.max_leverage)) return NextResponse.json({ok:false,error:'For Futures, provide an integer leverage from 1 up to the configured max_leverage ('+risk.max_leverage+').',riskLimit:Number(risk.max_leverage)},{status:400});
   b.leverage=leverage;
  }
  if(Array.isArray(risk.allowed_exchanges)&&risk.allowed_exchanges.length&&!risk.allowed_exchanges.includes(x.record.name)) return NextResponse.json({ok:false,error:'Exchange is blocked by the active risk policy.'},{status:403});
  let effectivePrice=price;
  if(droGuard?.entry && type==='MARKET') effectivePrice=Number(droGuard.entry);
  // A base-quantity MARKET order still needs a trustworthy reference price for
  // max-order and position-risk checks. Never treat a missing price as zero or guess.
  if(type==='MARKET' && quantity!==undefined && !(effectivePrice!==undefined && effectivePrice>0)){
   const ticker=await exchangeManager.ticker(x.record.name,x.credentials,symbol);
   const marketPrice=num(ticker?.lastPrice??ticker?.price??ticker?.last);
   if(marketPrice===undefined||marketPrice<=0) return NextResponse.json({ok:false,error:'A valid exchange market price is unavailable; order sizing was blocked safely.'},{status:503});
   effectivePrice=marketPrice;
  }
  const notional=calculateOrderNotional({quantity,quoteQuantity,referencePrice:effectivePrice});
  if(notional===null) return NextResponse.json({ok:false,error:'Unable to determine order notional. Provide price for LIMIT orders.'},{status:400});
  if(notional>Number(risk.max_order_usd)) return NextResponse.json({ok:false,error:'Order exceeds max_order_usd ('+risk.max_order_usd+').'},{status:403});
  if(droGuard && type==='LIMIT' && price!==undefined){const deviation=Math.abs(price-Number(droGuard.entry))/Number(droGuard.entry)*100;if(!Number.isFinite(deviation)||deviation>0.5)return NextResponse.json({ok:false,error:'DRO execution blocked: limit price is more than 0.5% away from the approved entry.'},{status:409});}
  await ensureExchangeSchema();
  let dynamicRisk:any=null;
  let openExposure=0;
  // Apply the position ceiling to every potentially exposure-increasing order,
  // not only DRO-autonomous proposals. Spot sells are treated as reductions;
  // Futures orders remain conservative because this endpoint does not accept reduceOnly.
  const addsExposure=orderAddsExposure({droGuard:droGuard!==null,accountType,side});
  if(addsExposure){
   const exposure=await db().query("SELECT COALESCE(SUM(COALESCE(current_notional,0)),0)::numeric AS exposure FROM trades WHERE user_id=$1 AND parent_trade_id IS NULL AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED')",[userId]);
   openExposure=Number(exposure.rows[0]?.exposure||0);
   if(!isWithinPositionLimit(openExposure,notional,Number(risk.max_position_usd))) return NextResponse.json({ok:false,error:'Order blocked: projected account exposure exceeds max_position_usd.',currentExposure:openExposure,requestedNotional:notional,maxPositionUsd:Number(risk.max_position_usd)},{status:403});
  }
  if(droGuard){
   const realized=await db().query("SELECT COALESCE(SUM(CASE WHEN realized_pnl<0 THEN -realized_pnl ELSE 0 END),0)::numeric AS loss FROM trades WHERE user_id=$1 AND closed_at>=CURRENT_DATE",[userId]);
   const symbolExposure=await db().query("SELECT COALESCE(SUM(COALESCE(current_notional,0)),0)::numeric AS exposure FROM trades WHERE user_id=$1 AND parent_trade_id IS NULL AND symbol=$2 AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED')",[userId,symbol]);
   const streak=await db().query("SELECT realized_pnl FROM trades WHERE user_id=$1 AND parent_trade_id IS NULL AND state='CLOSED' ORDER BY closed_at DESC LIMIT 5",[userId]);
   let consecutiveLosses=0; for(const row of streak.rows){const pnl=Number(row.realized_pnl); if(Number.isFinite(pnl)&&pnl<0) consecutiveLosses++; else break;}
   dynamicRisk=calculateDynamicRisk({risk,advanced:intelligence.marketData,technical:intelligence.technical,side:side as 'BUY'|'SELL',entry:Number(droGuard.entry),stop:Number(droGuard.stopLoss),takeProfit:Number(droGuard.takeProfit),confidence:Number(droGuard.confidence),dailyRealizedLoss:Number(realized.rows[0]?.loss||0),openExposure,symbolExposure:Number(symbolExposure.rows[0]?.exposure||0),consecutiveLosses});
   const requestedQty=quantity??(quoteQuantity!/Number(droGuard.entry));
   if(!dynamicRisk.allowed){
    await audit({userId,action:'DYNAMIC_RISK_DECISION',exchange:x.record.name,symbol,source:'DRO_RISK_ENGINE',result:JSON.stringify({allowed:false,riskBudgetUsd:dynamicRisk.riskBudgetUsd,riskMultiplier:dynamicRisk.riskMultiplier,levelQuality:dynamicRisk.levelQuality,blocks:dynamicRisk.blocks}),status:'BLOCKED'});
    return NextResponse.json({ok:false,error:'DRO dynamic risk engine blocked the order.',dynamicRisk},{status:403});
   }
   await audit({userId,action:'DYNAMIC_RISK_DECISION',exchange:x.record.name,symbol,source:'DRO_RISK_ENGINE',result:JSON.stringify({allowed:true,riskBudgetUsd:dynamicRisk.riskBudgetUsd,riskMultiplier:dynamicRisk.riskMultiplier,levelQuality:dynamicRisk.levelQuality,recommendedQuantity:dynamicRisk.recommendedQuantity}),status:'PASSED'});
   if(!Number.isFinite(requestedQty)||requestedQty<=0||requestedQty>Number(dynamicRisk.recommendedQuantity)) return NextResponse.json({ok:false,error:'DRO dynamic risk engine blocked the order: requested size exceeds the context-aware risk budget.',requestedQuantity:requestedQty,recommendedQuantity:dynamicRisk.recommendedQuantity,dynamicRisk},{status:403});
  }
  const count=await db().query("SELECT COUNT(*)::int AS n FROM trades WHERE user_id=$1 AND parent_trade_id IS NULL AND created_at>=CURRENT_DATE",[userId]);
  if(Number(count.rows[0]?.n||0)>=Number(risk.max_trades)) return NextResponse.json({ok:false,error:'Daily trade limit reached ('+risk.max_trades+').'},{status:403});
  const clientOrderId='FLI_'+crypto.randomBytes(12).toString('hex'); const p:any={symbol,side,type,clientOrderId};
  if(accountType==='FUTURES')p.leverage=Number(b.leverage);
  if(quantity!==undefined)p.quantity=quantity; if(quoteQuantity!==undefined)p.quoteOrderQty=quoteQuantity;
  if(type==='LIMIT'){p.timeInForce='GTC';p.price=price;}
  if(mode==='PAPER'){
   const simulated={orderId:'PAPER_'+clientOrderId,clientOrderId,status:'FILLED',symbol,side,type,quantity:quantity??null,quoteOrderQty:quoteQuantity??null,price:effectivePrice??null,simulated:true};
   const inserted=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,quote_quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id",[userId,exchangeId,symbol,side,type,quantity??null,quoteQuantity??null,effectivePrice??null,clientOrderId,simulated.orderId,'FILLED',simulated]);
   await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[inserted.rows[0].id,'CREATED','FILLED','PAPER_EXECUTION',simulated]);
   await audit({userId,action:'CREATE_ORDER',exchange:x.record.name,symbol,source:'PAPER_ENGINE',result:'Simulated',status:'FILLED'});
   return NextResponse.json({ok:true,mode:'PAPER',order:simulated,clientOrderId});
  }
  if(mode==='CONFIRM') return NextResponse.json({ok:true,mode:'CONFIRM',previewOnly:true,executionStatus:'NOT_SUBMITTED',intent:{exchangeId,symbol,side,type,quantity:quantity??null,quoteOrderQty:quoteQuantity??null,price:price??null,clientOrderId},message:'Preview only: this release has no confirmation-to-live-submission endpoint. No exchange order was sent.'},{status:200});
  if(!risk.autonomous_enabled) return NextResponse.json({ok:false,error:'AUTONOMOUS mode is disabled in risk settings.'},{status:403});
  if(process.env.FLI_LIVE_TRADING_ENABLED!=='true') return NextResponse.json({ok:false,error:'Live execution is locked by the server.'},{status:403});
  if(!x.record.permissions?.trading) return NextResponse.json({ok:false,error:'Trading permission is disabled on this API key.'},{status:403});
  if(!droGuard) return NextResponse.json({ok:false,error:'DRO execution guard is required for autonomous orders.'},{status:409});
  // This release does not yet have a verified atomic entry + exchange-active SL/TP workflow for both Spot and USD-M Futures.
  // Refuse autonomous live entries rather than opening an unprotected position and merely storing stop/target values in the DB.
  return NextResponse.json({ok:false,error:'AUTONOMOUS LIVE ENTRY IS TEMPORARILY BLOCKED: exchange-side stop-loss and take-profit protection must be submitted and verified before live entry can be enabled. PAPER mode remains available; CONFIRM mode creates an intent only.',droGuard:{status:'BLOCKED',reason:'PROTECTION_WORKFLOW_NOT_VERIFIED'}},{status:409});

 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Order failed'},{status:502})}
}

/** Serialize order risk checks and order/ledger writes against reconciliation. */
export async function POST(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req.clone(),16_384);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const exchangeId=String(parsed.value.exchangeId||'').trim();
  if(!exchangeId) return NextResponse.json({ok:false,error:'exchangeId is required.'},{status:400});
  return await withExchangeReconciliationLock(userId,exchangeId,()=>postOrderUnlocked(req));
 }catch(error){
  if(error instanceof ReconciliationLockUnavailableError){
   return NextResponse.json({ok:false,error:'RECONCILIATION_IN_PROGRESS',message:'Another exchange operation is in progress. Retry shortly.'},{status:409,headers:{'Cache-Control':'no-store','Retry-After':'3'}});
  }
  return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Order failed'},{status:502,headers:{'Cache-Control':'no-store'}});
 }
}
