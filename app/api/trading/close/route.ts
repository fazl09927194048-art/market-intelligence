import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import crypto from 'node:crypto';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,getTradingRisk,audit,listExchanges,ensureExchangeSchema,db,withExchangeReconciliationLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {createTradeForOrder,runExchangeReconciliation} from '@/lib/trade-lifecycle';

export const dynamic='force-dynamic';

function n(v:unknown){const x=Number(v);return Number.isFinite(x)?x:0}

async function postCloseUnlocked(req:NextRequest){
 let reservedCommandId:string|undefined;
 try{
  if(!isSameOriginRequest(req)) return NextResponse.json({ok:false,error:'Cross-origin trading requests are blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-close',20); if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const userId=await getSessionUserId();
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,16_384); if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status}); const b=parsed.value;
  let exchangeId=String(b.exchangeId||'');
  const symbol=String(b.symbol||'').toUpperCase();
  const requestedQuantity=b.quantity===undefined?undefined:Number(b.quantity);
  const closeAll=b.closeAll===true;
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json({ok:false,error:'symbol is required.'},{status:400});
  if(!closeAll && (requestedQuantity===undefined || !Number.isFinite(requestedQuantity) || requestedQuantity<=0)) {
   return NextResponse.json({ok:false,error:'Provide a positive quantity to close, or set closeAll=true explicitly to close the entire available spot balance.'},{status:400});
  }
  const risk=await getTradingRisk(userId);
  // Emergency stop blocks new exposure, never risk-reducing closes.
  if(!exchangeId){
   const xs=await listExchanges(userId);
   if(xs.length!==1) return NextResponse.json({ok:false,error:'Select the exchange to close; multiple exchanges are connected.'},{status:409});
   exchangeId=String(xs[0].id);
  }
  const x=await getExchange(userId,exchangeId);
  if(x.record.name!=='binance') return NextResponse.json({ok:false,error:'Close-position execution is currently implemented for Binance.'},{status:501});
  if(!x.record.permissions?.trading) return NextResponse.json({ok:false,error:'Trading permission is disabled on this API key.'},{status:403});

  const accountType=String(x.record.account_type||'SPOT').toUpperCase();
  let available=0;
  let orderSide:'BUY'|'SELL'='SELL';
  if(accountType==='FUTURES') {
    const result=await exchangeManager.positions(x.record.name,x.credentials);
    const positions=Array.isArray(result?.positions)?result.positions:[];
    const matching=positions.filter((v:any)=>String(v?.symbol||'').toUpperCase()===symbol&&Math.abs(n(v?.positionAmt))>0);
    if(matching.length>1) return NextResponse.json({ok:false,error:'Multiple open Futures positions exist for this symbol (likely Hedge mode). Automatic close is blocked because positionSide-aware closing is not yet supported.'},{status:409});
    const position=matching[0];
    if(position && String(position.positionSide||'BOTH').toUpperCase()!=='BOTH') return NextResponse.json({ok:false,error:'Binance Hedge Mode positionSide is not supported by this close executor yet. No order was submitted; switch to One-way Mode only after reviewing all open positions, or close manually on the exchange.'},{status:409});
    const amount=n(position?.positionAmt);
    available=Math.abs(amount);
    if(amount<0) orderSide='BUY';
    if(available<=0) return NextResponse.json({ok:false,error:'No open Futures position exists for '+symbol+'.'},{status:409});
  } else {
    const baseAsset=symbol.replace(/USDT$|USDC$|BUSD$|FDUSD$/,'');
    if(!baseAsset||baseAsset===symbol) return NextResponse.json({ok:false,error:'Unsupported quote asset for automatic spot close.'},{status:400});
    const balances=await exchangeManager.balance(x.record.name,x.credentials);
    const row=Array.isArray(balances)?balances.find((v:any)=>String(v?.asset||'').toUpperCase()===baseAsset):null;
    available=n(row?.free);
    if(available<=0) return NextResponse.json({ok:false,error:'No available spot balance to close for '+symbol+'.'},{status:409});
  }
  let quantity=closeAll?available:Number(requestedQuantity);
  if(!Number.isFinite(quantity)||quantity<=0) return NextResponse.json({ok:false,error:'Close quantity must be positive.'},{status:400});
  if(quantity>available) return NextResponse.json({ok:false,error:'Requested close quantity exceeds the available balance or position.'},{status:409});
  if(accountType==='FUTURES'){
   const marketData=await exchangeManager.markets(x.record.name,x.credentials);
   const market=(Array.isArray(marketData?.symbols)?marketData.symbols:[]).find((v:any)=>String(v?.symbol||'').toUpperCase()===symbol);
   if(!market) return NextResponse.json({ok:false,error:'Futures market metadata is unavailable for '+symbol+'; close order was not submitted.'},{status:503});
   const filters=Array.isArray(market.filters)?market.filters:[];
   const marketLot=filters.find((v:any)=>v?.filterType==='MARKET_LOT_SIZE'&&Number(v?.stepSize)>0);
   const lot=filters.find((v:any)=>v?.filterType==='LOT_SIZE'&&Number(v?.stepSize)>0);
   const step=Number(marketLot?.stepSize||lot?.stepSize||0);
   const minQty=Number(marketLot?.minQty||lot?.minQty||0);
   if(step>0) quantity=Math.floor((quantity+step*1e-10)/step)*step;
   quantity=Number(quantity.toPrecision(12));
   if(!Number.isFinite(quantity)||quantity<=0||(minQty>0&&quantity<minQty)) return NextResponse.json({ok:false,error:'Close quantity is below the Futures market minimum or does not match the exchange quantity step; no order was submitted.'},{status:400});
  }
  const intent={exchangeId,symbol,side:orderSide,type:'MARKET',quantity,reason:String(b.reason||'DRO user command'),closeAll};
  const mode=String(risk.execution_mode||'PAPER').toUpperCase();
  if(mode==='PAPER') return NextResponse.json({ok:true,mode:'PAPER',action:'CLOSE_POSITION',intent,simulated:true});
  if(mode==='CONFIRM') return NextResponse.json({ok:true,mode:'CONFIRM',action:'CLOSE_POSITION',previewOnly:true,executionStatus:'NOT_SUBMITTED',intent,message:'Preview only: this release has no confirmation-to-live-submission endpoint. No exchange close order was sent.'},{status:200});
  if(mode!=='AUTONOMOUS') return NextResponse.json({ok:false,error:'Invalid execution mode.'},{status:500});
  if(!risk.autonomous_enabled) return NextResponse.json({ok:false,error:'AUTONOMOUS mode is disabled in risk settings.'},{status:403});
  if(process.env.FLI_LIVE_TRADING_ENABLED!=='true') return NextResponse.json({ok:false,error:'Live execution is locked by the server.'},{status:403});

  await ensureExchangeSchema();
  const parentSide=accountType==='FUTURES'?(orderSide==='BUY'?'SELL':'BUY'):'BUY';
  const parentResult=await db().query("SELECT id,state FROM trades WHERE user_id=$1 AND exchange_id=$2 AND symbol=$3 AND side=$4 AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED') ORDER BY created_at DESC",[userId,exchangeId,symbol,parentSide]);
  if(parentResult.rows.length>1) return NextResponse.json({ok:false,error:'Multiple active trade records match this exchange position. Automatic close is blocked to prevent incorrect P/L attribution; reconcile the trade ledger first.'},{status:409});
  const parentTradeId=parentResult.rows[0]?.id?String(parentResult.rows[0].id):undefined;
  // A close request can be retried by a browser, proxy, or user tap. Require a stable
  // caller idempotency key and reserve it before contacting the exchange. If the
  // exchange call times out ambiguously, the reservation is retained for reconciliation
  // rather than allowing a second close order to be submitted.
  const idempotencyKey=String(b.idempotencyKey||req.headers.get('idempotency-key')||'').trim();
  if(!/^[A-Za-z0-9._:-]{12,128}$/.test(idempotencyKey)) return NextResponse.json({ok:false,error:'A stable idempotencyKey (12–128 letters, digits, dot, underscore, colon or hyphen) is required for autonomous close requests.'},{status:400});
  const reservation=await db().query("INSERT INTO trade_commands(trade_id,user_id,intent,payload,status,idempotency_key) VALUES($1,$2,'CLOSE_POSITION',$3,'SUBMITTING',$4) ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING id",[parentTradeId||null,userId,intent,idempotencyKey]);
  if(!reservation.rows[0]){
   const prior=await db().query("SELECT status FROM trade_commands WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1",[userId,idempotencyKey]);
   return NextResponse.json({ok:false,error:'This close request key has already been used. No second exchange order was submitted.',existingStatus:prior.rows[0]?.status||'UNKNOWN'},{status:409});
  }
  reservedCommandId=String(reservation.rows[0].id);
  const clientOrderId='FLI_CLOSE_'+crypto.randomBytes(12).toString('hex');
  await db().query("UPDATE trade_commands SET payload=payload || $1::jsonb,updated_at=now() WHERE id=$2 AND user_id=$3 AND status='SUBMITTING'",[JSON.stringify({clientOrderId,symbol,side:orderSide,quantity,exchangeId}),reservedCommandId,userId]);
  let result:any;
  try{
   result=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol,side:orderSide,type:'MARKET',quantity:quantity.toString(),...(accountType==='FUTURES'?{reduceOnly:true}:{}),newOrderRespType:'FULL',clientOrderId});
  }catch(error){
   try{
    const recovered=await exchangeManager.status(x.record.name,x.credentials,symbol,undefined,clientOrderId);
    if(recovered&&String(recovered.status||recovered.orderStatus||'').length) result=recovered;
    else throw new Error('Order not found by client ID.');
   }catch{throw error;}
  }
  const status=String(result.status||'ACKNOWLEDGED').toUpperCase();
  if(['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(status)){
   await db().query("UPDATE trade_commands SET status='REJECTED',updated_at=now() WHERE id=$1",[reservedCommandId]);
   await audit({userId,action:'CLOSE_POSITION_REJECTED',exchange:x.record.name,symbol,orderId:String(result.orderId||clientOrderId),source:'DRO_TOOL',result:'Exchange returned a terminal non-fill status for the close order; no closing trade was recorded.',status});
   return NextResponse.json({ok:false,error:'Exchange did not accept the close order ('+status+'). No closing trade was recorded.',exchangeStatus:status},{status:502});
  }
  const inserted=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",[userId,exchangeId,symbol,orderSide,'MARKET',quantity,Number(result.avgPrice||result.price)||null,clientOrderId,String(result.orderId||''),status,result]);
  await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[inserted.rows[0].id,'CREATED',status,'CLOSE_SUBMITTED',result]);
  const tradeId=await createTradeForOrder({userId,exchangeId,orderId:inserted.rows[0].id,exchangeOrderId:String(result.orderId||''),clientOrderId,symbol,side:orderSide,executionMode:'AUTONOMOUS',quantity,parentTradeId});
  await db().query("UPDATE trades SET state='CLOSING',closed_quantity=0,exit_reason=$1,updated_at=now() WHERE id=$2",[intent.reason,tradeId]);
  await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[tradeId,'CREATED','CLOSING','CLOSE_SUBMITTED','DRO_TOOL',intent.reason,result]);
  await db().query("UPDATE trade_commands SET status='SUBMITTED',payload=$1,updated_at=now() WHERE id=$2",[{...intent,exchangeOrderId:String(result.orderId||''),clientOrderId,status},reservedCommandId]);
  let verification:any=null;
  try{verification=await exchangeManager.status(x.record.name,x.credentials,symbol,String(result.orderId||''),clientOrderId);}catch{}
  await audit({userId,action:'CLOSE_POSITION',exchange:x.record.name,symbol,orderId:String(result.orderId||clientOrderId),source:'DRO_TOOL',result:'Position close submitted; verification attempted',status:status});
  return NextResponse.json({ok:true,mode:'AUTONOMOUS',action:'CLOSE_POSITION',symbol,side:orderSide,quantity,tradeId,order:result,verification,reason:intent.reason});
 }catch(e){
  if(reservedCommandId){try{await db().query("UPDATE trade_commands SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1 AND status='SUBMITTING'",[reservedCommandId]);}catch{}}
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Close position failed',reconciliationRequired:Boolean(reservedCommandId)},{status:502});
 }
}

/**
 * Serialize close-position reads, exchange submission and ledger writes with
 * reconciliation for the same user/exchange. Reconciliation itself runs only
 * after the lock is released to avoid nested advisory-lock acquisition.
 */
export async function POST(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req.clone(),16_384);
  if(!parsed.ok) return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  let exchangeId=String(parsed.value.exchangeId||'');
  if(!exchangeId){
   const xs=await listExchanges(userId);
   if(xs.length===1) exchangeId=String(xs[0].id);
  }
  if(!exchangeId) return postCloseUnlocked(req);
  const response=await withExchangeReconciliationLock(userId,exchangeId,()=>postCloseUnlocked(req));
  if(response.ok){
   const payload=await response.clone().json().catch(()=>null);
   if(payload?.ok===true && payload?.mode==='AUTONOMOUS'){
    try{
     await runExchangeReconciliation(userId,exchangeId,String(payload.symbol||parsed.value.symbol||''));
    }catch(error){
     return NextResponse.json({
      ...payload,
      reconciliationRequired:true,
      reconciliationError:error instanceof Error?error.message:'Post-close reconciliation failed',
      message:'The exchange close request was accepted, but ledger reconciliation needs retry. Do not submit a duplicate close request.'
     },{status:202,headers:{'Cache-Control':'no-store','Retry-After':'3'}});
    }
   }
  }
  return response;
 }catch(error){
  if(error instanceof ReconciliationLockUnavailableError){
   return NextResponse.json({ok:false,error:'RECONCILIATION_IN_PROGRESS',message:'Another exchange reconciliation or close operation is already running. Retry shortly.'},{status:409,headers:{'Cache-Control':'no-store','Retry-After':'3'}});
  }
  return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Close position failed'},{status:502,headers:{'Cache-Control':'no-store'}});
 }
}
