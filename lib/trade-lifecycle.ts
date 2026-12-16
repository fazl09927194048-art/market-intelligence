import {db,ensureExchangeSchema,getExchange,audit,withExchangeReconciliationLock} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {resolveRequestedBaseQuantity} from '@/lib/exchange/lifecycle-quantity';

const TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH']);
const STATE_RANK:Record<string,number>={CREATED:0,VALIDATING:1,APPROVED:2,SUBMITTING:3,ACKNOWLEDGED:4,PARTIALLY_FILLED:5,FILLED:6,PROTECTION_PENDING:7,PROTECTED:8,MONITORING:9,ADJUSTING:10,CLOSING:11,CLOSED:12,REJECTED:99,CANCELLED:99,CANCELED:99,EXPIRED:99,EXPIRED_IN_MATCH:99,FAILED:99,UNKNOWN:98,RECONCILIATION_REQUIRED:97,EMERGENCY_CLOSED:99};

export type LifecycleSync={checked:number;updated:number;events:number;open:number;terminal:number;errors:string[];checkedAt:string};

function num(v:unknown){const n=Number(v);return Number.isFinite(n)?n:undefined}
function normalizeRemoteStatus(v:unknown, fallback:string){const s=String(v||fallback).toUpperCase();if(s==='CANCELLED')return 'CANCELLED';if(s==='CANCELED')return 'CANCELED';if(s==='PARTIALLY_FILLED')return 'PARTIALLY_FILLED';if(s==='NEW'||s==='PENDING_NEW'||s==='ACKNOWLEDGED')return 'ACKNOWLEDGED';if(s==='FILLED')return 'FILLED';if(s==='REJECTED')return 'REJECTED';if(s==='EXPIRED'||s==='EXPIRED_IN_MATCH')return s;return s||fallback}
function lifecycleState(orderStatus:string,tradeState:string,executed:number,requested:number,isClosingOrder=false){
 const s=normalizeRemoteStatus(orderStatus,tradeState);
 if(s==='FILLED')return isClosingOrder||tradeState==='CLOSING'?'CLOSED':'FILLED';
 if(s==='PARTIALLY_FILLED'||(requested>0&&executed>0&&executed<requested))return isClosingOrder||tradeState==='CLOSING'?'CLOSING':'PARTIALLY_FILLED';
 if(['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(s))return s;
 if(isClosingOrder||tradeState==='CLOSING')return 'CLOSING';
 if(['PROTECTED','MONITORING','ADJUSTING'].includes(tradeState))return tradeState;
 return s==='ACKNOWLEDGED'?'ACKNOWLEDGED':tradeState||'UNKNOWN';
}
function validTransition(previous:string,next:string){
 if(previous===next)return true;
 if(STATE_RANK[previous]===undefined||STATE_RANK[next]===undefined)return false;
 if(next==='RECONCILIATION_REQUIRED'||next==='UNKNOWN')return true;
 if(previous==='RECONCILIATION_REQUIRED'||previous==='UNKNOWN')return ['ACKNOWLEDGED','PARTIALLY_FILLED','FILLED','CLOSED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH','PROTECTION_PENDING','PROTECTED','MONITORING','ADJUSTING','CLOSING'].includes(next);
 if(STATE_RANK[previous]>=90)return false;
 if(next==='PARTIALLY_FILLED'&&previous==='FILLED')return false;
 if(next==='CLOSED'&&previous!=='CLOSING')return false;
 return STATE_RANK[next]>=STATE_RANK[previous]||next==='CLOSING';
}

async function reconcileOrderLifecycleUnlocked(userId:string,exchangeId:string,symbol?:string):Promise<LifecycleSync>{
 await ensureExchangeSchema();
 const x=await getExchange(userId,exchangeId);
 const params:any[]=[userId,exchangeId];
 let where='o.user_id=$1 AND o.exchange_id=$2';
 if(symbol){params.push(symbol.toUpperCase());where+=' AND o.symbol=$3';}
 const rows=await db().query(`SELECT o.id,o.symbol,o.client_order_id,o.exchange_order_id,o.status,o.quantity,o.raw,t.id AS trade_id,t.state AS trade_state,t.filled_quantity,t.remaining_quantity,t.original_quantity,t.parent_trade_id FROM orders o LEFT JOIN trades t ON t.order_id=o.id WHERE ${where} ORDER BY o.created_at DESC LIMIT 100`,params);
 let updated=0,events=0,open=0,terminal=0; const errors:string[]=[];
 for(const row of rows.rows){
  try{
   let remote:any;
   try{remote=await exchangeManager.status(x.record.name,x.credentials,row.symbol,row.exchange_order_id||undefined,row.client_order_id||undefined);}
   catch(firstError){
    if(row.client_order_id){
     try{remote=await exchangeManager.status(x.record.name,x.credentials,row.symbol,undefined,row.client_order_id);}catch{throw firstError;}
    }else throw firstError;
   }
   const remoteStatus=normalizeRemoteStatus(remote?.status||remote?.orderStatus,row.status);
   if(row.parent_trade_id&&String(row.client_order_id||'').startsWith('FLI_CMD_')&&(remote?.status||remote?.orderStatus)){
    const commandStatus=['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(remoteStatus)?'REJECTED':'SUBMITTED';
    await db().query("UPDATE trade_commands SET status=$1,updated_at=now() WHERE trade_id=$2 AND status='SUBMISSION_UNKNOWN' AND intent IN ('CLOSE_POSITION','PARTIAL_CLOSE')",[commandStatus,row.parent_trade_id]);
   }
   const executed=num(remote?.executedQty??remote?.executedQuantity??remote?.filledQuantity)??num(row.filled_quantity)??0;
   const requested=resolveRequestedBaseQuantity(row.quantity,row.original_quantity);
   const nextOrder=remoteStatus;
   const currentOrder=String(row.status||'UNKNOWN').toUpperCase();
   // Refresh raw exchange fields on every pass, even when the status label is unchanged.
   // Incremental fill accounting depends on the last observed cumulative quote amount.
   await db().query('UPDATE orders SET status=$1,raw=$2,exchange_order_id=COALESCE($3,exchange_order_id),updated_at=now() WHERE id=$4',[nextOrder,remote,remote?.orderId!==undefined?String(remote.orderId):null,row.id]);
   if(nextOrder!==currentOrder){
    await db().query('INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)',[row.id,currentOrder,nextOrder,'LIFECYCLE_RECONCILIATION',remote]);
    updated++;events++;
   }
   if(row.trade_id){
    const tradeState=String(row.trade_state||'UNKNOWN').toUpperCase();
    let nextTrade=lifecycleState(nextOrder,tradeState,executed,requested,String(row.client_order_id||'').startsWith('FLI_CLOSE_'));
    if(!validTransition(tradeState,nextTrade)) nextTrade='RECONCILIATION_REQUIRED';
    const avgRaw=num(remote?.avgPrice??remote?.averageFillPrice);
    const lastRaw=num(remote?.lastFillPrice??remote?.lastExecutedPrice);
    const avg=avgRaw!==undefined&&avgRaw>0?avgRaw:null;
    const last=lastRaw!==undefined&&lastRaw>0?lastRaw:null;
    const fee=num(remote?.commission??remote?.fees);
    const remaining=Math.max(0,requested-executed);
    await db().query(`UPDATE trades SET state=$1,filled_quantity=$2,remaining_quantity=$3,average_fill_price=COALESCE($4,average_fill_price),last_fill_price=COALESCE($5,last_fill_price),fees=COALESCE($6,fees),submitted_at=COALESCE(submitted_at,created_at),first_fill_at=CASE WHEN $2>0 AND first_fill_at IS NULL THEN now() ELSE first_fill_at END,filled_at=CASE WHEN $1='FILLED' THEN COALESCE(filled_at,now()) ELSE filled_at END,exchange_order_id=COALESCE($8,exchange_order_id),updated_at=now() WHERE id=$7`,[nextTrade,executed,remaining,avg,last,fee,row.trade_id,remote?.orderId!==undefined?String(remote.orderId):null]);
    if(nextTrade==='CLOSED') await db().query("UPDATE trades SET closed_at=COALESCE(closed_at,now()),updated_at=now() WHERE id=$1",[row.trade_id]);
    if(nextTrade!==tradeState){
     await db().query('INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)',[row.trade_id,tradeState,nextTrade,'EXCHANGE_RECONCILIATION','system','Remote exchange state synchronized',remote]);
     events++;
     if(nextTrade==='CLOSED') await finalizeTradeOutcome(userId,row.trade_id);
    }

    // Close orders are linked to their parent position. Apply only the newly filled
    // quantity so repeated reconciliation cannot double-count partial closes.
    if(row.parent_trade_id){
     const priorFilled=num(row.filled_quantity)??0;
     const deltaFilled=Math.max(0,executed-priorFilled);
     if(deltaFilled>0){
      const parent=await db().query("SELECT id,state,side,average_fill_price,realized_pnl,filled_quantity,closed_quantity,original_quantity FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[row.parent_trade_id,userId]);
      const p=parent.rows[0];
      if(p){
       const currentFilled=Math.max(0,num(p.filled_quantity)??0);
       const currentClosed=Math.max(0,num(p.closed_quantity)??0);
       const originalQty=Math.max(0,num(p.original_quantity)??currentFilled);
       const nextClosed=Math.min(originalQty,currentClosed+deltaFilled);
       const remainingPosition=Math.max(0,currentFilled-nextClosed);
       const fullyClosed=remainingPosition<=1e-12;
       const previousParentState=String(p.state||'UNKNOWN').toUpperCase();
       const protection=await db().query("SELECT stop_order_id,take_profit_order_id FROM trade_protection WHERE trade_id=$1 LIMIT 1",[row.parent_trade_id]);
       const pr=protection.rows[0];
       let cancelFailed=false;
       if(pr){
        for(const siblingId of [pr.stop_order_id,pr.take_profit_order_id]){
         if(!siblingId) continue;
         try{
          const canceled=await exchangeManager.cancel(x.record.name,x.credentials,row.symbol,String(siblingId));
          const cancelStatus=String(canceled?.status||'').toUpperCase();
          if(cancelStatus!=='CANCELED'&&cancelStatus!=='CANCELLED') cancelFailed=true;
         }catch{cancelFailed=true;}
        }
       }
       const nextParentState=fullyClosed?'CLOSED':(pr?'PROTECTION_PENDING':previousParentState);
       const entryPrice=num(p.average_fill_price);
       const priorRaw=row.raw&&typeof row.raw==='object'?row.raw:{};
       const previousCumulativeQuote=num(priorRaw.cummulativeQuoteQty??priorRaw.cumulativeQuoteQty??priorRaw.cumulativeQuoteQuantity);
       const currentCumulativeQuote=num(remote?.cummulativeQuoteQty??remote?.cumulativeQuoteQty??remote?.cumulativeQuoteQuantity);
       const lastFillPrice=num(remote?.lastFillPrice??remote?.lastExecutedPrice);
       const reportedAverage=num(remote?.avgPrice??remote?.averageFillPrice);
       let exitPrice:number|undefined;
       if(currentCumulativeQuote!==undefined&&currentCumulativeQuote>0){
        const quoteDelta=priorFilled<=0?currentCumulativeQuote:currentCumulativeQuote-(previousCumulativeQuote??0);
        if(quoteDelta>0)exitPrice=quoteDelta/deltaFilled;
       }
       if((exitPrice===undefined||exitPrice<=0)&&lastFillPrice!==undefined&&lastFillPrice>0)exitPrice=lastFillPrice;
       if((exitPrice===undefined||exitPrice<=0)&&priorFilled<=0&&reportedAverage!==undefined&&reportedAverage>0)exitPrice=reportedAverage;
       const priorRealized=num(p.realized_pnl)??0;
       const side=String(p.side||'BUY').toUpperCase();
       let pnlVerified=false;
       let realizedDelta=0;
       if(entryPrice!==undefined&&entryPrice>0&&exitPrice!==undefined&&exitPrice>0){
        pnlVerified=true;
        realizedDelta=(side==='SELL'?(entryPrice-exitPrice):(exitPrice-entryPrice))*deltaFilled;
       }
       const nextRealized=priorRealized+realizedDelta;
       await db().query("UPDATE trades SET closed_quantity=$1,remaining_quantity=$2,realized_pnl=$3,unrealized_pnl=CASE WHEN $4<=1e-12 THEN 0 ELSE unrealized_pnl END,state=$5,closed_at=CASE WHEN $5='CLOSED' THEN COALESCE(closed_at,now()) ELSE closed_at END,updated_at=now() WHERE id=$6",[nextClosed,remainingPosition,nextRealized,remainingPosition,nextParentState,row.parent_trade_id]);
       if(!pnlVerified){
        await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'CLOSE_PNL_UNVERIFIED','WARNING',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,'Close fill was reconciled, but the exchange response did not contain a reliable incremental execution price. Realized PnL was not estimated.','CLOSE_PNL_UNVERIFIED:'+row.parent_trade_id+':'+String(nextClosed)]);
       }
       if(nextParentState!==previousParentState){
        await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)",[row.parent_trade_id,previousParentState,nextParentState,'POSITION_CLOSE_RECONCILED','system',fullyClosed?'Closing order fully filled on exchange':'Partial close filled; protection must be re-established for the remaining quantity']);
        events++;
       }
       if(pr){
        if(fullyClosed&&!cancelFailed){
         await db().query("UPDATE trade_protection SET status='CLOSED',updated_at=now() WHERE trade_id=$1",[row.parent_trade_id]);
        }else if(!fullyClosed&&!cancelFailed){
         await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',stop_order_id=NULL,take_profit_order_id=NULL,updated_at=now() WHERE trade_id=$1",[row.parent_trade_id]);
        }else{
         await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[row.parent_trade_id]);
         await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_CANCEL_UNVERIFIED','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,'A protection-order cancellation could not be verified after a close fill. Check the exchange before replacing protection.','PROTECTION_CANCEL_UNVERIFIED:'+row.parent_trade_id+':'+String(nextClosed)]);
        }
        if(!fullyClosed){
         await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,'Partial close filled: prior protection was canceled or requires verification; re-establish protection for the remaining quantity.','PARTIAL_PROTECTION:'+row.parent_trade_id+':'+String(nextClosed)]);
        }
       }
       if(fullyClosed) await finalizeTradeOutcome(userId,row.parent_trade_id);
      }
     }
    }
   }
   if(TERMINAL.has(nextOrder))terminal++;else open++;
  }catch(e){
   errors.push(`${row.symbol}:${e instanceof Error?e.message:'status check failed'}`);
   if(row.trade_id){
    try{
     const current=String(row.trade_state||'UNKNOWN').toUpperCase();
     if(current!=='CLOSED'&&current!=='REJECTED'&&current!=='CANCELED'&&current!=='CANCELLED'){
      await db().query('UPDATE trades SET state=$1,updated_at=now() WHERE id=$2',['RECONCILIATION_REQUIRED',row.trade_id]);
      await db().query('INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)',[row.trade_id,current,'RECONCILIATION_REQUIRED','EXCHANGE_RECONCILIATION_FAILED','system',e instanceof Error?e.message:'status check failed']);
     }
    }catch{}
   }
  }
 }
 return{checked:rows.rows.length,updated,events,open,terminal,errors,checkedAt:new Date().toISOString()};
}


/** Public reconciliation entry point serializes all exchange-state mutations. */
export async function reconcileOrderLifecycle(userId:string,exchangeId:string,symbol?:string):Promise<LifecycleSync>{
 return withExchangeReconciliationLock(userId,exchangeId,()=>reconcileOrderLifecycleUnlocked(userId,exchangeId,symbol));
}

export async function finalizeTradeOutcome(userId:string,tradeId:string){
 await ensureExchangeSchema();
 const r=await db().query('SELECT * FROM trades WHERE id=$1 AND user_id=$2',[tradeId,userId]); const t=r.rows[0]; if(!t||String(t.state)!=='CLOSED') return false;
 const pnl=num(t.realized_pnl)??num(t.unrealized_pnl)??0; const start=new Date(t.created_at).getTime(); const end=new Date(t.closed_at||new Date()).getTime();
 await db().query(`INSERT INTO trade_outcomes(trade_id,prediction,execution,pnl,mfe,mae,duration_seconds,exit_reason,thesis_validity,prediction_at,outcome_at,strategy_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),$11) ON CONFLICT(trade_id) DO UPDATE SET pnl=EXCLUDED.pnl,mfe=EXCLUDED.mfe,mae=EXCLUDED.mae,duration_seconds=EXCLUDED.duration_seconds,exit_reason=EXCLUDED.exit_reason,thesis_validity=EXCLUDED.thesis_validity,outcome_at=now()`,
 [tradeId,JSON.stringify({plannedEntry:t.planned_entry,stop:t.stop_price,takeProfit:t.take_profit_price,cycleId:t.cycle_id}),JSON.stringify({averageFill:t.average_fill_price,fees:t.fees,slippage:t.actual_slippage}),pnl,t.mfe,t.mae,Math.max(0,Math.floor((end-start)/1000)),t.exit_reason||'CLOSED',t.thesis_status||'UNKNOWN',t.created_at,t.strategy_version||null]);
 return true;
}

export async function createTradeForOrder(input:{userId:string;exchangeId:string;orderId:string;exchangeOrderId?:string;clientOrderId?:string;symbol:string;side:string;executionMode:string;cycleId?:string;strategyVersion?:string;droVersion?:string;decisionTraceId?:string;plannedEntry?:number;quantity?:number;stopPrice?:number;takeProfitPrice?:number;plannedHorizonMinutes?:number;parentTradeId?:string}){
 await ensureExchangeSchema();
 const r=await db().query(`INSERT INTO trades(user_id,exchange_id,symbol,side,execution_mode,order_id,exchange_order_id,client_order_id,cycle_id,strategy_version,dro_version,decision_trace_id,parent_trade_id,planned_entry,original_quantity,remaining_quantity,stop_price,take_profit_price,planned_horizon_minutes,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,$18,'CREATED') RETURNING id`,[input.userId,input.exchangeId,input.symbol,input.side,input.executionMode,input.orderId,input.exchangeOrderId||null,input.clientOrderId||null,input.cycleId||null,input.strategyVersion||null,input.droVersion||null,input.decisionTraceId||null,input.parentTradeId||null,input.plannedEntry??null,input.quantity??0,input.stopPrice??null,input.takeProfitPrice??null,input.plannedHorizonMinutes??null]);
 const tradeId=r.rows[0].id;
 await db().query('INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)',[tradeId,'','CREATED','TRADE_CREATED','system','Order linked to lifecycle']);
 return tradeId;
}

async function syncActiveTradeValuationsUnlocked(userId:string,exchangeId:string,symbol?:string){
 await ensureExchangeSchema();
 const x=await getExchange(userId,exchangeId);
 const params:any[]=[userId,exchangeId]; let where="user_id=$1 AND exchange_id=$2 AND parent_trade_id IS NULL AND (client_order_id IS NULL OR client_order_id NOT LIKE 'FLI_CLOSE_%') AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH','FAILED','EMERGENCY_CLOSED')";
 if(symbol){params.push(symbol.toUpperCase());where+=" AND symbol=$3";}
 const rows=await db().query("SELECT * FROM trades WHERE "+where+" ORDER BY created_at DESC LIMIT 100",params);
 let updated=0; const alerts:any[]=[];
 for(const t of rows.rows){
  try{
   const ticker=await exchangeManager.ticker(x.record.name,x.credentials,t.symbol);
   const price=num(ticker?.lastPrice??ticker?.price);
   const entry=num(t.average_fill_price??t.submitted_price??t.planned_entry);
   const filled=num(t.filled_quantity)??0; const closed=num(t.closed_quantity)??0; const original=num(t.original_quantity)??0; const qty=filled>0?Math.max(0,filled-Math.max(0,closed)):(['FILLED','PROTECTED','MONITORING','ADJUSTING','CLOSING'].includes(String(t.state||'').toUpperCase())?Math.max(0,original):0);
   if(price===undefined||entry===undefined||qty<=0) continue;
   const side=String(t.side).toUpperCase();
   const pnl=(side==='SELL'?(entry-price):(price-entry))*qty;
   const pct=entry?((side==='SELL'?(entry-price):(price-entry))/entry)*100:0;
   const mfe=Math.max(num(t.mfe)??0,pnl); const mae=Math.min(num(t.mae)??0,pnl);
   await db().query("UPDATE trades SET current_price=$1,current_notional=$2,unrealized_pnl=$3,unrealized_pnl_pct=$4,mfe=$5,mae=$6,updated_at=now() WHERE id=$7",[price,price*qty,pnl,pct,mfe,mae,t.id]);
   updated++;
   const severity=pct<=-3?'CRITICAL':pct<=-1?'WARNING':pct>=3?'SUCCESS':pct>=1?'INFO':'';
   if(severity){
    const type=pct<=-1?'LOSS_REVIEW':'PROFIT_REVIEW';
    const dedupe=`${t.id}:${type}:${Math.floor(pct)}`;
    const message=pct<=-1?`Position ${t.symbol} is ${pct.toFixed(2)}% in loss; review thesis, liquidity and protection.`:`Position ${t.symbol} is ${pct.toFixed(2)}% in profit; review protection and exit context.`;
    const a=await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,dedupe_key) DO NOTHING RETURNING id",[t.id,userId,type,severity,message,dedupe]);
    if(a.rows[0]) alerts.push(a.rows[0]);
   }
  }catch(e){}
 }
 return {checked:rows.rows.length,updated,alerts,checkedAt:new Date().toISOString()};
}


/** Public valuation sync is serialized with lifecycle reconciliation for this exchange. */
export async function syncActiveTradeValuations(userId:string,exchangeId:string,symbol?:string){
 return withExchangeReconciliationLock(userId,exchangeId,()=>syncActiveTradeValuationsUnlocked(userId,exchangeId,symbol));
}
