import crypto from 'node:crypto';
import {db,ensureExchangeSchema,getExchange,getTradingRisk,audit,withExchangeReconciliationLock} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {createTradeForOrder,reconcileOrderLifecycle} from '@/lib/trade-lifecycle';
import {assertSpotOnlyTradeCommand} from '@/lib/exchange/account-capability-guards';

export type TradeIntent='CLOSE_POSITION'|'PARTIAL_CLOSE'|'MOVE_STOP_TO_BREAKEVEN'|'TIGHTEN_STOP'|'MONITOR_ONLY'|'CONDITIONAL_CLOSE'|'UNKNOWN';
function openPositionQuantity(trade:any){
 const filled=Number(trade?.filled_quantity);
 const closed=Number(trade?.closed_quantity);
 const original=Number(trade?.original_quantity);
 const state=String(trade?.state||'').toUpperCase();
 if(Number.isFinite(filled)&&filled>0) return Math.max(0,filled-(Number.isFinite(closed)?Math.max(0,closed):0));
 if(['FILLED','PROTECTED','MONITORING','ADJUSTING','CLOSING'].includes(state)&&Number.isFinite(original)&&original>0) return original;
 return 0;
}


async function withTradeReconciliationLock<T>(userId:string,tradeId:string,work:()=>Promise<T>):Promise<T>{
 await ensureExchangeSchema();
 const lookup=await db().query("SELECT exchange_id FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[tradeId,userId]);
 if(!lookup.rows[0]) throw new Error('Trade not found.');
 const exchangeId=String(lookup.rows[0].exchange_id||'');
 if(!exchangeId) throw new Error('Trade has no exchange association.');
 return withExchangeReconciliationLock(userId,exchangeId,work);
}

export function parseTradeIntent(input:string){
 const text=String(input||'').trim().toLowerCase();
 if(!text)return {intent:'UNKNOWN' as TradeIntent,confidence:0,needsClarification:true,reason:'Empty command.'};
 if(/نصف|half|50\s*%/.test(text)&&/(ببند|بستن|close|ببندش)/.test(text))return {intent:'PARTIAL_CLOSE' as TradeIntent,quantityPct:50,confidence:.98,needsClarification:false};
 if(/سر.?استاپ|استاپ.*ورود|break.?even|breakeven/.test(text))return {intent:'MOVE_STOP_TO_BREAKEVEN' as TradeIntent,confidence:.95,needsClarification:false};
 if(/استاپ.*نزدیک|tighten.*stop/.test(text))return {intent:'TIGHTEN_STOP' as TradeIntent,confidence:.92,needsClarification:false};
 if(/فقط.*مانیتور|مانیتور.*کن|دست نزن|monitor only/.test(text))return {intent:'MONITOR_ONLY' as TradeIntent,confidence:.95,needsClarification:false};
 if(/اگر|در صورت|conditional/.test(text)&&/(ضرر|loss|سود|profit).*(\d+(?:\.\d+)?)\s*%/.test(text)){const m=text.match(/(ضرر|loss|سود|profit).*?(\d+(?:\.\d+)?)\s*%/); const kind=/سود|profit/.test(text)?'PROFIT_PCT':'LOSS_PCT'; return {intent:'CONDITIONAL_CLOSE' as TradeIntent,conditionType:kind,conditionValue:Number(m?.[2]),confidence:.92,needsClarification:false};}
 if(/ببند|بستن|بسته.*کن|close|exit/.test(text))return {intent:'CLOSE_POSITION' as TradeIntent,confidence:.97,needsClarification:false};
 return {intent:'UNKNOWN' as TradeIntent,confidence:.2,needsClarification:true,reason:'No safe trading intent matched.'};
}

export async function resolveActiveTrades(userId:string,symbol?:string){
 await ensureExchangeSchema();
 const params:any[]=[userId];
 let where='user_id=$1 AND state NOT IN (\'CLOSED\',\'REJECTED\',\'CANCELED\',\'CANCELLED\',\'EXPIRED\',\'FAILED\')';
 if(symbol){params.push(symbol.toUpperCase());where+=' AND symbol=$2';}
 const r=await db().query(`SELECT id,symbol,side,state,average_fill_price,current_price,unrealized_pnl,unrealized_pnl_pct,stop_price,take_profit_price,risk_level,thesis_status,created_at,updated_at FROM trades WHERE ${where} ORDER BY created_at DESC LIMIT 20`,params);
 return r.rows;
}

export async function createCommand(userId:string,tradeId:string|undefined,intent:TradeIntent,payload:any,idempotencyKey:string){
 await ensureExchangeSchema();
 const r=await db().query(`INSERT INTO trade_commands(trade_id,user_id,intent,payload,status,idempotency_key) VALUES($1,$2,$3,$4,CASE WHEN $3 IN ('CONDITIONAL_CLOSE','MONITOR_ONLY') THEN 'ARMED' ELSE 'RECEIVED' END,$5) ON CONFLICT(user_id,idempotency_key) DO UPDATE SET updated_at=now() RETURNING id,status,trade_id,intent,payload,idempotency_key`,[tradeId||null,userId,intent,payload,idempotencyKey]);
 return r.rows[0];
}


async function executeProtectionCommandUnlocked(userId:string,tradeId:string,stopPrice:number,takeProfitPrice:number){
 await ensureExchangeSchema();
 if(!Number.isFinite(stopPrice)||stopPrice<=0||!Number.isFinite(takeProfitPrice)||takeProfitPrice<=0) throw new Error('Valid stop-loss and take-profit prices are required.');
 const t=await db().query("SELECT * FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[tradeId,userId]);
 if(!t.rows[0]) throw new Error('Trade not found.');
 const trade=t.rows[0]; const risk=await getTradingRisk(userId);
 if(risk.emergency_stop) throw new Error('Emergency stop is active.');
 const x=await getExchange(userId,String(trade.exchange_id));
 assertSpotOnlyTradeCommand(x.credentials.accountType,'protection placement');
 if(String(x.record.name).toLowerCase()!=='binance') throw new Error('Protection execution currently supports Binance.');
 if(!x.record.permissions?.trading) throw new Error('Trading permission is disabled on this API key.');
 if(String(trade.side).toUpperCase()!=='BUY') throw new Error('Spot protection currently requires a long BUY position.');
 const qty=openPositionQuantity(trade);
 if(!Number.isFinite(qty)||qty<=0) throw new Error('No protected position quantity is available.');
 const mode=String(risk.execution_mode||'PAPER').toUpperCase();
 const payload={tradeId,symbol:trade.symbol,quantity:qty,stopPrice,takeProfitPrice};
 if(mode==='PAPER') return {mode,simulated:true,verified:true,payload};
 if(mode==='CONFIRM') return {mode,requiresConfirmation:true,verified:false,payload};
 if(mode!=='AUTONOMOUS'||!risk.autonomous_enabled||process.env.FLI_LIVE_TRADING_ENABLED!=='true') throw new Error('Live protection is not enabled by the current execution policy.');
 const stopClient='FLI_SL_'+crypto.randomBytes(10).toString('hex'), tpClient='FLI_TP_'+crypto.randomBytes(10).toString('hex');
 let stop:any;
 try{stop=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol:trade.symbol,side:'SELL',type:'STOP_LOSS_LIMIT',timeInForce:'GTC',quantity:String(qty),price:String(stopPrice),stopPrice:String(stopPrice),newOrderRespType:'FULL',clientOrderId:stopClient});}
 catch(firstError){
  try{stop=await exchangeManager.status(x.record.name,x.credentials,trade.symbol,undefined,stopClient);}catch{throw firstError;}
 }
 let tp:any=null;
 try{tp=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol:trade.symbol,side:'SELL',type:'TAKE_PROFIT_LIMIT',timeInForce:'GTC',quantity:String(qty),price:String(takeProfitPrice),stopPrice:String(takeProfitPrice),newOrderRespType:'FULL',clientOrderId:tpClient});}
 catch(firstError){try{tp=await exchangeManager.status(x.record.name,x.credentials,trade.symbol,undefined,tpClient);}catch{try{if(stop?.orderId) await exchangeManager.cancel(x.record.name,x.credentials,trade.symbol,String(stop.orderId),stopClient);}catch{} throw firstError;}}
 const stopStatus=String(stop?.status||'').toUpperCase(), tpStatus=String(tp?.status||'').toUpperCase();
 const verifiedStop=stopStatus==='NEW'||stopStatus==='PENDING_NEW'||stopStatus==='ACKNOWLEDGED';
 const verifiedTp=tpStatus==='NEW'||tpStatus==='PENDING_NEW'||tpStatus==='ACKNOWLEDGED';
 if(!verifiedStop||!verifiedTp){
  try{if(stop?.orderId)await exchangeManager.cancel(x.record.name,x.credentials,trade.symbol,String(stop.orderId));}catch{}
  try{if(tp?.orderId)await exchangeManager.cancel(x.record.name,x.credentials,trade.symbol,String(tp.orderId));}catch{}
  throw new Error('Exchange did not confirm both protection orders as active; position was not marked PROTECTED.');
 }
 const sp=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,'SELL','STOP_LOSS_LIMIT',$4,$5,$6,$7,$8,$9) RETURNING id",[userId,trade.exchange_id,trade.symbol,qty,stopPrice,stopClient,String(stop?.orderId||''),stopStatus,stop]);
 const tpOrder=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,'SELL','TAKE_PROFIT_LIMIT',$4,$5,$6,$7,$8,$9) RETURNING id",[userId,trade.exchange_id,trade.symbol,qty,takeProfitPrice,tpClient,String(tp?.orderId||''),tpStatus,tp]);
 await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5),($6,$2,$7,$8,$9)",[sp.rows[0].id,'CREATED',stopStatus,'PROTECTION_SUBMITTED',stop,tpOrder.rows[0].id,tpStatus,'PROTECTION_SUBMITTED',tp]);
 await db().query("INSERT INTO trade_protection(trade_id,stop_order_id,take_profit_order_id,stop_price,take_profit_price,status,verified_at,updated_at) VALUES($1,$2,$3,$4,$5,'PROTECTED',now(),now()) ON CONFLICT(trade_id) DO UPDATE SET stop_order_id=EXCLUDED.stop_order_id,take_profit_order_id=EXCLUDED.take_profit_order_id,stop_price=EXCLUDED.stop_price,take_profit_price=EXCLUDED.take_profit_price,status='PROTECTED',verified_at=now(),updated_at=now()",[tradeId,String(stop.orderId||''),String(tp?.orderId||''),stopPrice,takeProfitPrice]);
 await db().query("UPDATE trades SET stop_price=$1,take_profit_price=$2,state='PROTECTED',updated_at=now() WHERE id=$3",[stopPrice,takeProfitPrice,tradeId]);
 await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)",[tradeId,trade.state,'PROTECTED','PROTECTION_PLACED','DRO_TOOL','Stop-loss and take-profit orders submitted']);
 return {mode,protected:true,stop,takeProfit:tp,verified:true};
}

/** Protection placement shares the same exchange lock as reconciliation and closes. */
export async function executeProtectionCommand(userId:string,tradeId:string,stopPrice:number,takeProfitPrice:number){
 return withTradeReconciliationLock(userId,tradeId,()=>executeProtectionCommandUnlocked(userId,tradeId,stopPrice,takeProfitPrice));
}

async function executeStopAdjustmentCommandUnlocked(userId:string,tradeId:string,intent:Extract<TradeIntent,'MOVE_STOP_TO_BREAKEVEN'|'TIGHTEN_STOP'>,requestedStop?:number){
 await ensureExchangeSchema();
 const r=await db().query("SELECT * FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[tradeId,userId]);
 if(!r.rows[0]) throw new Error('Trade not found.');
 const trade=r.rows[0]; const risk=await getTradingRisk(userId);
 if(risk.emergency_stop) throw new Error('Emergency stop is active.');
 if(String(trade.side).toUpperCase()!=='BUY') throw new Error('Spot stop adjustment currently supports long BUY positions only.');
 const entry=Number(trade.average_fill_price??trade.submitted_price??trade.planned_entry);
 const current=Number(trade.current_price); const oldStop=Number(trade.stop_price);
 if(!Number.isFinite(entry)||entry<=0) throw new Error('Trade has no valid entry price.');
 let stop=intent==='MOVE_STOP_TO_BREAKEVEN'?entry:Number(requestedStop);
 if(!Number.isFinite(stop)||stop<=0) throw new Error('A valid stop price is required.');
 if(intent==='MOVE_STOP_TO_BREAKEVEN'&&Number.isFinite(current)&&current<=entry) throw new Error('Break-even is not allowed while the position is not above entry.');
 if(intent==='TIGHTEN_STOP'){
   if(!Number.isFinite(current)||!Number.isFinite(oldStop)||current<=entry) throw new Error('Tighten stop requires a profitable position with an existing stop.');
   if(stop<=oldStop||stop>=current) throw new Error('Tightened stop must be above the existing stop and below current price.');
 }
 if(stop>=current&&Number.isFinite(current)) throw new Error('Stop must remain below current price.');
 const x=await getExchange(userId,String(trade.exchange_id));
 assertSpotOnlyTradeCommand(x.credentials.accountType,'stop adjustment');
 if(String(x.record.name).toLowerCase()!=='binance'||!x.record.permissions?.trading) throw new Error('Binance trading permission is required.');
 const mode=String(risk.execution_mode||'PAPER').toUpperCase();
 if(mode==='PAPER') return {mode,simulated:true,stopPrice:stop,verified:true};
 if(mode==='CONFIRM') return {mode,requiresConfirmation:true,stopPrice:stop,verified:false};
 if(mode!=='AUTONOMOUS'||!risk.autonomous_enabled||process.env.FLI_LIVE_TRADING_ENABLED!=='true') throw new Error('Live protection adjustment is not enabled.');
 const p=await db().query("SELECT * FROM trade_protection WHERE trade_id=$1 LIMIT 1",[tradeId]);
 const protection=p.rows[0];
 const qty=openPositionQuantity(trade);
 if(qty<=0) throw new Error('No protected quantity is available.');
 if(protection?.stop_order_id){
  try{await exchangeManager.cancel(x.record.name,x.credentials,trade.symbol,String(protection.stop_order_id));}
  catch(e){throw new Error('Existing stop could not be cancelled safely; no replacement was submitted.');}
 }
 await db().query("UPDATE trades SET state='PROTECTION_PENDING',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','FAILED','REJECTED')",[tradeId]);
 const cid='FLI_SL_'+crypto.randomBytes(10).toString('hex');
 let order:any;
 try{order=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol:trade.symbol,side:'SELL',type:'STOP_LOSS_LIMIT',timeInForce:'GTC',quantity:String(qty),price:String(stop),stopPrice:String(stop),newOrderRespType:'FULL',clientOrderId:cid});}
 catch(e){
  await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[tradeId]);
  await db().query("UPDATE trades SET state='PROTECTION_PENDING',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','FAILED','REJECTED')",[tradeId]);
  return {mode,failed:true,unprotected:true,previousStop:oldStop,stopPrice:stop,error:e instanceof Error?e.message:'Stop replacement failed'};
 }
 let stopStatus=String(order?.status||'').toUpperCase(); const stopOrderId=String(order?.orderId||'');
 if(!stopStatus && stopOrderId){
  try{
   const verified=await exchangeManager.status(x.record.name,x.credentials,trade.symbol,stopOrderId,cid);
   stopStatus=String(verified?.status||verified?.orderStatus||'').toUpperCase();
   if(verified?.status) order={...order,...verified};
  }catch{}
 }
 const verifiedStop=stopStatus==='NEW'||stopStatus==='PENDING_NEW'||stopStatus==='ACKNOWLEDGED';
 if(!verifiedStop){
  try{if(stopOrderId)await exchangeManager.cancel(x.record.name,x.credentials,trade.symbol,stopOrderId,cid);}catch{}
  await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[tradeId]);
  await db().query("UPDATE trades SET state='PROTECTION_PENDING',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','FAILED','REJECTED')",[tradeId]);
  throw new Error('Exchange did not confirm the replacement stop as active; trade remains unprotected.');
 }
 const stopDb=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,'SELL','STOP_LOSS_LIMIT',$4,$5,$6,$7,$8,$9) RETURNING id",[userId,trade.exchange_id,trade.symbol,qty,stop,cid,stopOrderId,stopStatus,order]);
 await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[stopDb.rows[0].id,'CREATED',stopStatus,'PROTECTION_ADJUSTED',order]);
 await db().query("INSERT INTO trade_protection(trade_id,stop_order_id,take_profit_order_id,stop_price,take_profit_price,status,verified_at,updated_at) VALUES($1,$2,$3,$4,$5,'PROTECTED',now(),now()) ON CONFLICT(trade_id) DO UPDATE SET stop_order_id=EXCLUDED.stop_order_id,stop_price=EXCLUDED.stop_price,status='PROTECTED',verified_at=now(),updated_at=now()",[tradeId,stopOrderId,protection?.take_profit_order_id||null,stop,trade.take_profit_price??null]);
 await db().query("UPDATE trades SET stop_price=$1,state=CASE WHEN state IN ('CLOSING','CLOSED') THEN state ELSE 'PROTECTED' END,updated_at=now() WHERE id=$2",[stop,tradeId]);
 await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[tradeId,trade.state,'PROTECTED',intent,'DRO_TOOL','Stop adjusted',order]);
 return {mode,adjusted:true,stopPrice:stop,order,verified:true};
}

/** Stop adjustments use the same per-exchange lock as reconciliation and closes. */
export async function executeStopAdjustmentCommand(userId:string,tradeId:string,intent:Extract<TradeIntent,'MOVE_STOP_TO_BREAKEVEN'|'TIGHTEN_STOP'>,requestedStop?:number){
 return withTradeReconciliationLock(userId,tradeId,()=>executeStopAdjustmentCommandUnlocked(userId,tradeId,intent,requestedStop));
}

async function executeCloseCommandUnlocked(userId:string,tradeId:string,intent:TradeIntent,quantityPct=100){
 await ensureExchangeSchema();
 const t=await db().query("SELECT * FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[tradeId,userId]);
 if(!t.rows[0]) throw new Error('Trade not found.');
 const trade=t.rows[0];
 const risk=await getTradingRisk(userId);
 if(risk.emergency_stop) throw new Error('Emergency stop is active.');
 if(!['CLOSE_POSITION','PARTIAL_CLOSE'].includes(intent)) throw new Error('This executor only handles position-close commands.');
 const pct=Math.min(100,Math.max(1,Number(quantityPct)||100));
 const pendingClose=await db().query("SELECT id,state FROM trades WHERE parent_trade_id=$1 AND user_id=$2 AND state NOT IN ('FILLED','CLOSED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH','FAILED') LIMIT 1",[tradeId,userId]);
 if(pendingClose.rows[0]) throw new Error('A previous close order is still unresolved. Reconcile its exchange status before submitting another close.');
 const pendingReservation=await db().query("SELECT o.id,o.status FROM orders o LEFT JOIN trades child ON child.order_id=o.id WHERE o.user_id=$1 AND o.exchange_id=$2 AND o.symbol=$3 AND o.side='SELL' AND o.type='MARKET' AND ((left(o.client_order_id,8)='FLI_CMD_' AND (child.parent_trade_id=$4 OR child.id IS NULL)) OR left(o.client_order_id,10)='FLI_CLOSE_') AND o.status NOT IN ('FILLED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH') LIMIT 1",[userId,trade.exchange_id,trade.symbol,tradeId]);
 if(pendingReservation.rows[0]) throw new Error('A previous close submission is still unresolved, including its reservation record. Reconcile its exchange status before retrying.');
 const x=await getExchange(userId,String(trade.exchange_id));
 assertSpotOnlyTradeCommand(x.credentials.accountType,'position close');
 if(String(x.record.name).toLowerCase()!=='binance') throw new Error('Command execution currently supports Binance.');
 if(!x.record.permissions?.trading) throw new Error('Trading permission is disabled on this API key.');
 const base=String(trade.symbol).replace(/USDT$|USDC$|BUSD$|FDUSD$/,'');
 if(!base||base===trade.symbol) throw new Error('Unsupported quote asset for automatic spot close.');
 const balances=await exchangeManager.balance(x.record.name,x.credentials);
 const row=Array.isArray(balances)?balances.find((v:any)=>String(v?.asset||'').toUpperCase()===base):null;
 const available=Number(row?.free||0);
 const positionQty=openPositionQuantity(trade); const qty=Math.floor(Math.min(available,positionQty)*(pct/100)*1e8)/1e8;
 if(!Number.isFinite(qty)||qty<=0) throw new Error('No available spot balance for this close command.');
 const mode=String(risk.execution_mode||'PAPER').toUpperCase();
 const clientOrderId='FLI_CMD_'+crypto.randomBytes(12).toString('hex');
 const intentData={symbol:trade.symbol,side:'SELL',type:'MARKET',quantity:qty,quantityPct:pct,clientOrderId};
 if(mode==='PAPER'){
   await db().query("UPDATE trade_commands SET status='SIMULATED',updated_at=now() WHERE trade_id=$1 AND user_id=$2 AND status='RECEIVED' AND intent=$3",[tradeId,userId,intent]);
   return {mode,simulated:true,action:intent,intent:intentData,verified:true};
 }
 if(mode==='CONFIRM') return {mode,requiresConfirmation:true,action:intent,intent:intentData,verified:false};
 if(mode!=='AUTONOMOUS') throw new Error('Invalid execution mode.');
 if(!risk.autonomous_enabled) throw new Error('AUTONOMOUS mode is disabled in risk settings.');
 if(process.env.FLI_LIVE_TRADING_ENABLED!=='true') throw new Error('Live execution is locked by the server.');
 // Reserve the order and child trade before exchange I/O. A timeout can then be
 // reconciled by clientOrderId without allowing the same command to submit twice.
 const reservation=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,'SELL','MARKET',$4,NULL,$5,NULL,'SUBMITTING',$6) RETURNING id",[userId,trade.exchange_id,trade.symbol,qty,clientOrderId,{submission:'reserved_before_exchange_call'}]);
 await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[reservation.rows[0].id,'CREATED','SUBMITTING','COMMAND_CLOSE_RESERVED',{clientOrderId}]);
 const closeTradeId=await createTradeForOrder({userId,exchangeId:String(trade.exchange_id),orderId:reservation.rows[0].id,clientOrderId,symbol:trade.symbol,side:'SELL',executionMode:mode,quantity:qty,parentTradeId:tradeId});
 await db().query("UPDATE trades SET state='SUBMITTING',updated_at=now() WHERE id=$1",[closeTradeId]);
 await db().query("UPDATE trade_commands SET status='SUBMITTING',updated_at=now() WHERE trade_id=$1 AND user_id=$2 AND status='RECEIVED' AND intent=$3",[tradeId,userId,intent]);
 let result:any;
 try{
  result=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol:trade.symbol,side:'SELL',type:'MARKET',quantity:String(qty),newOrderRespType:'FULL',clientOrderId});
 }catch(error){
  const message=error instanceof Error?error.message:'Exchange submission outcome is unknown.';
  await db().query("UPDATE orders SET status='SUBMISSION_UNKNOWN',raw=$1,updated_at=now() WHERE id=$2",[{submission:'unknown',clientOrderId,error:message},reservation.rows[0].id]);
  await db().query("UPDATE trades SET state='SUBMITTING',updated_at=now() WHERE id=$1",[closeTradeId]);
  await db().query("UPDATE trade_commands SET status='SUBMISSION_UNKNOWN',updated_at=now() WHERE trade_id=$1 AND user_id=$2 AND status='SUBMITTING' AND intent=$3",[tradeId,userId,intent]);
  await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[reservation.rows[0].id,'SUBMITTING','SUBMISSION_UNKNOWN','COMMAND_CLOSE_OUTCOME_UNKNOWN',{error:message}]);
  return {mode,action:intent,intent:intentData,tradeId,closeTradeId,clientOrderId,reconciliationRequired:true,message:'Exchange submission outcome is unknown. The reserved client order id is retained; reconcile before retrying.'};
 }
 const remoteId=String(result.orderId||'');
 let status=String(result.status||'').toUpperCase();
 if(!status&&remoteId){
  try{
   const verified=await exchangeManager.status(x.record.name,x.credentials,trade.symbol,remoteId,clientOrderId);
   status=String(verified?.status||verified?.orderStatus||'').toUpperCase();
  }catch{}
 }
 if(['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(status)){
  await db().query("UPDATE orders SET exchange_order_id=$1,status=$2,raw=$3,updated_at=now() WHERE id=$4",[remoteId,status,result,reservation.rows[0].id]);
  await db().query("UPDATE trades SET state=$1,updated_at=now() WHERE id=$2",[status==='CANCELLED'?'CANCELED':status==='EXPIRED_IN_MATCH'?'EXPIRED':status,closeTradeId]);
  await db().query("UPDATE trade_commands SET status='REJECTED',updated_at=now() WHERE trade_id=$1 AND user_id=$2 AND status='SUBMITTING' AND intent=$3",[tradeId,userId,intent]);
  await audit({userId,action:intent,exchange:x.record.name,symbol:trade.symbol,orderId:remoteId||clientOrderId,source:'DRO_COMMAND',result:'Exchange rejected close order',status});
  throw new Error('Exchange rejected the close order ('+status+').');
 }
 if(!status) status='ACKNOWLEDGED';
 const inserted=await db().query("UPDATE orders SET exchange_order_id=$1,status=$2,price=$3,raw=$4,updated_at=now() WHERE id=$5 RETURNING id",[remoteId,status,Number(result.avgPrice||result.price)||null,result,reservation.rows[0].id]);
 await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[inserted.rows[0].id,'SUBMITTING',status,'COMMAND_CLOSE_SUBMITTED',result]);
 await db().query("UPDATE trades SET exchange_order_id=$1,state=$2,submitted_at=now(),updated_at=now() WHERE id=$3",[remoteId,status==='FILLED'?'FILLED':status==='PARTIALLY_FILLED'?'PARTIALLY_FILLED':'ACKNOWLEDGED',closeTradeId]);
 if(pct>=100) await db().query("UPDATE trades SET state='CLOSING',exit_reason=$1,updated_at=now() WHERE id=$2",[intent,tradeId]);
 await db().query("UPDATE trade_commands SET status='SUBMITTED',updated_at=now() WHERE trade_id=$1 AND user_id=$2 AND status='SUBMITTING' AND intent=$3",[tradeId,userId,intent]);
 await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[tradeId,trade.state,'CLOSING','COMMAND_EXECUTED','DRO_TOOL','Natural-language close command',result]);
 let verification:any=null;
 try{verification=await exchangeManager.status(x.record.name,x.credentials,trade.symbol,remoteId,clientOrderId);}catch{}
 await audit({userId,action:intent,exchange:x.record.name,symbol:trade.symbol,orderId:remoteId||clientOrderId,source:'DRO_COMMAND',result:'Command submitted; verification attempted',status});
 return {mode,action:intent,intent:intentData,order:result,tradeId,closeTradeId,verification,verified:Boolean(verification?.status)};
}


/** Run post-close reconciliation only after releasing the command's exchange lock. */
export async function executeCloseCommand(userId:string,tradeId:string,intent:TradeIntent,quantityPct=100){
 const result=await withTradeReconciliationLock(userId,tradeId,()=>executeCloseCommandUnlocked(userId,tradeId,intent,quantityPct));
 if(result?.mode==='AUTONOMOUS'&&(result?.order||result?.reconciliationRequired)){
  try{
   const lookup=await db().query("SELECT exchange_id FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[tradeId,userId]);
   const exchangeId=String(lookup.rows[0]?.exchange_id||'');
   if(exchangeId){
    const sync=await reconcileOrderLifecycle(userId,exchangeId,String(result.intent?.symbol||''));
    if(sync.errors.length)return {...result,reconciliationRequired:true,reconciliation:sync,message:'The exchange order could not be fully reconciled. Do not submit a duplicate close command.'};
    if(result.reconciliationRequired)return {...result,reconciliationRequired:false,reconciliation:sync,message:'The reserved client order id was found and synchronized with the exchange. Do not retry while the order remains open.'};
    return {...result,reconciliation:sync};
   }
  }catch(error){
   return {...result,reconciliationRequired:true,reconciliationError:error instanceof Error?error.message:'Post-close reconciliation failed',message:'The exchange close was submitted, but reconciliation needs retry. Do not submit a duplicate close command.'};
  }
 }
 return result;
}
