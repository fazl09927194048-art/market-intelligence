import {db,ensureExchangeSchema,getExchange,audit,withExchangeReconciliationLock} from '@/lib/exchange/db';
import {evaluateTradeExits} from '@/lib/trade-exit-engine';
import {exchangeManager} from '@/lib/exchange/manager';
import {convertFillsToQuoteFees,splitTradingSymbol,calculateUnallocatedEntryFees,calculateTargetEntryFeeAllocation,calculateIncrementalFeeDelta,hasMaterialFeeAdjustment} from '@/lib/trade-fees';
import {normalizeRemoteStatus,lifecycleState,validTransition,remainingPositionQuantity,protectionStateAfterPartialClose,isActiveProtectionStatus} from '@/lib/exchange/lifecycle-state';
import {aggregateExecutionFills,matchesExecutionFillTotals,resolveReportedAverageFillPrice} from '@/lib/exchange/fill-accounting';

const TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH']);
export type LifecycleSync={checked:number;updated:number;events:number;open:number;terminal:number;errors:string[];checkedAt:string};

function num(v:unknown){const n=Number(v);return Number.isFinite(n)?n:undefined}
function remoteAveragePrice(remote:any,executed:number){
 return resolveReportedAverageFillPrice(remote,executed) ?? undefined;
}

async function cancelProtectionOrderSet(exchangeName:string,credentials:any,symbol:string,ids:any[]){
 const remaining:string[]=[];
 for(const value of ids){
  const id=String(value||''); if(!id) continue;
  let status='';
  try{const result=await exchangeManager.cancel(exchangeName,credentials,symbol,id);status=String(result?.status||'').toUpperCase();}catch{}
  if(!['CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH','REJECTED'].includes(status)){
   try{const result=await exchangeManager.status(exchangeName,credentials,symbol,id);status=String(result?.status||result?.orderStatus||'').toUpperCase();}catch{}
  }
  if(!['CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH','REJECTED'].includes(status)) remaining.push(id);
 }
 return {confirmed:remaining.length===0,remaining};
}

async function reconcileOrderLifecycleUnlocked(userId:string,exchangeId:string,symbol?:string):Promise<LifecycleSync>{
 await ensureExchangeSchema();
 const x=await getExchange(userId,exchangeId);
 const params:any[]=[userId,exchangeId];
 let where='o.user_id=$1 AND o.exchange_id=$2';
 if(symbol){params.push(symbol.toUpperCase());where+=' AND o.symbol=$3';}
 const rows=await db().query(`SELECT o.id,o.symbol,o.client_order_id,o.exchange_order_id,o.status,o.quantity,o.raw AS order_raw,t.id AS trade_id,t.state AS trade_state,t.filled_quantity,t.remaining_quantity,t.closed_quantity,t.parent_trade_id FROM orders o LEFT JOIN trades t ON t.order_id=o.id WHERE ${where} ORDER BY CASE WHEN UPPER(o.status) IN ('NEW','PENDING_NEW','ACKNOWLEDGED','PARTIALLY_FILLED','SUBMITTING','UNKNOWN','RECONCILIATION_REQUIRED') THEN 0 ELSE 1 END ASC,o.updated_at ASC LIMIT 500`,params);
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
   let feeAccounting:any={complete:false,quoteFees:0,unresolvedAssets:['FILLS_NOT_CHECKED']};
   let fills:any[]=[];
   let executionVerified=false;
   if(row.exchange_order_id){
    try{
     const fillResponse=await exchangeManager.fills(x.record.name,x.credentials,row.symbol,String(row.exchange_order_id));
     const fillEnvelope=fillResponse&&typeof fillResponse==='object'&&!Array.isArray(fillResponse)?fillResponse as {rows?:unknown[];complete?:unknown;blockers?:unknown}:null;
     const rawFills=Array.isArray(fillResponse)?fillResponse:Array.isArray(fillEnvelope?.rows)?fillEnvelope.rows:[];
     const paginationComplete=Array.isArray(fillResponse)?rawFills.length<1000:fillEnvelope?.complete===true;
     const fillBlockers=Array.isArray(fillEnvelope?.blockers)?fillEnvelope.blockers.filter((item):item is string=>typeof item==='string'):[];
     const targetOrderId=String(row.exchange_order_id);
     const hasUnattributedFill=rawFills.some((fill:any)=>!fill||typeof fill!=='object'||String(fill.orderId??'')!==targetOrderId);
     if(hasUnattributedFill)fillBlockers.push('Fill response contains a missing or mismatched order ID; execution cannot be attributed safely.');
     fills=rawFills.filter((fill:any)=>fill&&typeof fill==='object'&&String(fill.orderId??'')===targetOrderId);
     const executionFills=aggregateExecutionFills({rows:fills,complete:paginationComplete,blockers:fillBlockers});
     const reportedExecuted=num(remote?.executedQty??remote?.executedQuantity??remote?.filledQuantity)??0;
     const reportedAverage=remoteAveragePrice(remote,reportedExecuted);
     const noExecutionConfirmed=reportedExecuted<=0&&rawFills.length===0&&paginationComplete&&fillBlockers.length===0;
     executionVerified=noExecutionConfirmed
      ? true
      : matchesExecutionFillTotals(executionFills,reportedExecuted,reportedAverage??null);
     const pair=splitTradingSymbol(row.symbol);
     const thirdAssetPrices:Record<string,number>={};
     if(pair){
      const initial=convertFillsToQuoteFees(fills,row.symbol);
      for(const asset of initial.unresolvedAssets){
       if(asset==='UNKNOWN'||asset==='UNKNOWN_QUOTE_ASSET')continue;
       try{
        const ticker=await exchangeManager.ticker(x.record.name,x.credentials,asset+pair.quoteAsset);
        const price=num(ticker?.lastPrice??ticker?.price??ticker?.last);
        if(price!==undefined&&price>0)thirdAssetPrices[asset]=price;
       }catch{}
      }
      feeAccounting=convertFillsToQuoteFees(fills,row.symbol,thirdAssetPrices);
      if(!paginationComplete)feeAccounting={...feeAccounting,complete:false,unresolvedAssets:[...new Set([...feeAccounting.unresolvedAssets,'FILL_PAGINATION_INCOMPLETE'])]};
     }
    }catch(error){feeAccounting={complete:false,quoteFees:0,unresolvedAssets:['FILL_LOOKUP_FAILED']};}
   }
   const priorRaw=row.order_raw&&typeof row.order_raw==='object'?row.order_raw:{};
   const priorFeeTotal=num((priorRaw as any).feeQuoteTotal)??0;
   const reportedFeeQuoteTotal=Number(feeAccounting.quoteFees||0);
   const reportedExecuted=num(remote?.executedQty??remote?.executedQuantity??remote?.filledQuantity)??num(row.filled_quantity)??0;
   const requested=num(row.quantity)??0;
   const reportedAverage=remoteAveragePrice(remote,reportedExecuted);
   const hasExecution=reportedExecuted>0;
   if(hasExecution&&!executionVerified){
    feeAccounting={...feeAccounting,complete:false,unresolvedAssets:['FILL_EXECUTION_MISMATCH']};
   }
   const executed=hasExecution&&executionVerified?reportedExecuted:0;
   const persistedExecuted=executionVerified?reportedExecuted:(num(row.filled_quantity)??0);
   const lifecycleOrderStatus=(['FILLED','PARTIALLY_FILLED'].includes(remoteStatus)&&(!hasExecution||!executionVerified))?'RECONCILIATION_REQUIRED':remoteStatus;
   // Persist only the last confirmed complete fee total. Partial pages are diagnostic
   // data only and must not become the baseline for a later incremental fee delta.
   const feeQuoteTotal=feeAccounting.complete?reportedFeeQuoteTotal:priorFeeTotal;
   const feeDelta=calculateIncrementalFeeDelta(feeQuoteTotal,priorFeeTotal,Boolean(feeAccounting.complete));
   const nextRaw={...(remote&&typeof remote==='object'?remote:{}),fills,feeQuoteTotal,feeAccounting};
   const nextOrder=lifecycleOrderStatus;
   const currentOrder=String(row.status||'UNKNOWN').toUpperCase();
   await db().query('UPDATE orders SET raw=$1,updated_at=now() WHERE id=$2',[nextRaw,row.id]);
   if(nextOrder!==currentOrder){
    await db().query('UPDATE orders SET status=$1,updated_at=now() WHERE id=$2',[nextOrder,row.id]);
    await db().query('INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)',[row.id,currentOrder,nextOrder,'LIFECYCLE_RECONCILIATION',remote]);
    updated++;events++;
   }
   if(row.trade_id){
    await db().query("UPDATE trades SET fees=CASE WHEN $2 THEN $3 ELSE fees END,fees_complete=$2,entry_fees_complete=$2,updated_at=now() WHERE id=$1",[row.trade_id,Boolean(feeAccounting.complete),feeQuoteTotal]);
    if(!row.parent_trade_id&&feeAccounting.complete){
     const parentFees=await db().query("SELECT id,fees,fees_allocated,closed_quantity,filled_quantity,realized_pnl FROM trades WHERE id=$1 AND user_id=$2 AND parent_trade_id IS NULL LIMIT 1",[row.trade_id,userId]);
     const parentFeeRow=parentFees.rows[0];
     if(parentFeeRow){
      const target=calculateTargetEntryFeeAllocation(feeQuoteTotal,num(parentFeeRow.closed_quantity)??0,num(parentFeeRow.filled_quantity)??executed);
      const adjustment=target-(num(parentFeeRow.fees_allocated)??0);
      if(Math.abs(adjustment)>1e-12) await db().query("UPDATE trades SET realized_pnl=COALESCE(realized_pnl,0)-$2,fees_allocated=$3,updated_at=now() WHERE id=$1 AND user_id=$4",[row.trade_id,adjustment,target,userId]);
     }
    }
    const tradeState=String(row.trade_state||'UNKNOWN').toUpperCase();
    let nextTrade=lifecycleState(nextOrder,tradeState,executed,requested,Boolean(row.parent_trade_id));
    if(hasExecution&&!executionVerified) nextTrade='RECONCILIATION_REQUIRED';
    if(!validTransition(tradeState,nextTrade)) nextTrade='RECONCILIATION_REQUIRED';
    const avg=executionVerified?reportedAverage:undefined;
    const last=num(remote?.lastFillPrice??remote?.price);
    const remaining=remainingPositionQuantity(Boolean(row.parent_trade_id),requested,persistedExecuted,num(row.closed_quantity)??0);
    await db().query(`UPDATE trades SET state=$1,filled_quantity=$2,remaining_quantity=$3,average_fill_price=COALESCE($4,average_fill_price),last_fill_price=COALESCE($5,last_fill_price),submitted_at=COALESCE(submitted_at,created_at),first_fill_at=CASE WHEN $2>0 AND first_fill_at IS NULL THEN now() ELSE first_fill_at END,filled_at=CASE WHEN $1='FILLED' THEN COALESCE(filled_at,now()) ELSE filled_at END,updated_at=now() WHERE id=$6`,[nextTrade,persistedExecuted,remaining,avg,last,row.trade_id]);
    if(nextTrade==='CLOSED') await db().query("UPDATE trades SET closed_at=COALESCE(closed_at,now()),updated_at=now() WHERE id=$1",[row.trade_id]);
    if(nextTrade!==tradeState){
     await db().query('INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)',[row.trade_id,tradeState,nextTrade,'EXCHANGE_RECONCILIATION','system','Remote exchange state synchronized',remote]);
     events++;
     if(nextTrade==='CLOSED') await finalizeTradeOutcome(userId,row.trade_id);
    }

    // Close orders are linked to their parent position. Apply only the newly filled
    // quantity so repeated reconciliation cannot double-count partial closes.
    if(row.parent_trade_id&&executionVerified){
     await db().query("UPDATE trades SET fees_complete=COALESCE(entry_fees_complete,false) AND $2,updated_at=now() WHERE id=$1 AND user_id=$3",[row.parent_trade_id,Boolean(feeAccounting.complete),userId]);
     const priorFilled=num(row.filled_quantity)??0;
     const deltaFilled=Math.max(0,executed-priorFilled);
     if(deltaFilled>0){
      const parent=await db().query("SELECT id,state,side,average_fill_price,realized_pnl,filled_quantity,closed_quantity,original_quantity,stop_price,take_profit_price,fees,fees_allocated,fees_complete,entry_fees_complete FROM trades WHERE id=$1 AND user_id=$2 LIMIT 1",[row.parent_trade_id,userId]);
      const p=parent.rows[0];
      if(p){
       const previousParentState=String(p.state||'UNKNOWN').toUpperCase();
       const storedFilled=num(p.filled_quantity);
       const originalQty=Math.max(0,num(p.original_quantity)??0);
       const currentFilled=Math.max(0,storedFilled!==undefined&&storedFilled>0?storedFilled:(['FILLED','PROTECTED','MONITORING','ADJUSTING','CLOSING','PROTECTION_PENDING','RECONCILIATION_REQUIRED'].includes(previousParentState)?originalQty:0));
       const currentClosed=Math.max(0,num(p.closed_quantity)??0);
       const positionBasis=currentFilled>0?currentFilled:originalQty;
       const nextClosed=Math.min(positionBasis,currentClosed+deltaFilled);
       const remainingPosition=Math.max(0,positionBasis-nextClosed);
       const fullyClosed=remainingPosition<=1e-12;
       const nextParentState=fullyClosed?'CLOSED':previousParentState;
       const entryPrice=num(p.average_fill_price);
       // Binance order status reports a cumulative average price, not the price of
       // only the newly-filled slice. For later partial fills, derive the incremental
       // fill price from the change in cumulative quote quantity to avoid double-counting
       // earlier fills at a newer cumulative average.
       const previousOrderRaw=row.order_raw&&typeof row.order_raw==='object'?row.order_raw:{};
       const previousCumQuote=num(previousOrderRaw.cummulativeQuoteQty??previousOrderRaw.cumQuote??previousOrderRaw.cumQuoteQty);
       const currentCumQuote=num(remote?.cummulativeQuoteQty??remote?.cumQuote??remote?.cumQuoteQty);
       const cumulativeQuoteDelta=currentCumQuote!==undefined&&previousCumQuote!==undefined?currentCumQuote-previousCumQuote:undefined;
       const reportedAverage=remoteAveragePrice(remote,reportedExecuted);
       const incrementalExitPrice=priorFilled<=0?reportedAverage:
        (cumulativeQuoteDelta!==undefined&&deltaFilled>0&&cumulativeQuoteDelta>0?cumulativeQuoteDelta/deltaFilled:num(remote?.lastFillPrice));
       const priorRealized=num(p.realized_pnl)??0;
       const side=String(p.side||'BUY').toUpperCase();
       const grossRealizedDelta=entryPrice!==undefined&&incrementalExitPrice!==undefined
        ? (side==='SELL'?(entryPrice-incrementalExitPrice):(incrementalExitPrice-entryPrice))*deltaFilled
        : 0;
       const entryFeeTotal=num(p.fees)??0;
       const priorEntryFeesAllocated=num(p.fees_allocated)??0;
       const targetEntryFeesAllocated=calculateTargetEntryFeeAllocation(entryFeeTotal,nextClosed,positionBasis);
       const entryFeeAllocation=targetEntryFeesAllocated-priorEntryFeesAllocated;
       const netRealizedDelta=grossRealizedDelta-entryFeeAllocation-feeDelta;
       const nextRealized=priorRealized+netRealizedDelta;
       await db().query("UPDATE trades SET filled_quantity=GREATEST(COALESCE(filled_quantity,0),$1),closed_quantity=$2,remaining_quantity=$3,realized_pnl=$4,fees_allocated=$8,fees_complete=entry_fees_complete AND $9,unrealized_pnl=CASE WHEN $5<=1e-12 THEN 0 ELSE unrealized_pnl END,state=$6,closed_at=CASE WHEN $6='CLOSED' THEN COALESCE(closed_at,now()) ELSE closed_at END,updated_at=now() WHERE id=$7",[positionBasis,nextClosed,remainingPosition,nextRealized,remainingPosition,nextParentState,row.parent_trade_id,targetEntryFeesAllocated,Boolean(feeAccounting.complete)]);
       if(nextParentState!==previousParentState||deltaFilled>0){
        await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason) VALUES($1,$2,$3,$4,$5,$6)",[row.parent_trade_id,previousParentState,nextParentState,'POSITION_CLOSE_RECONCILED','system',fullyClosed?'Closing order fully filled on exchange':'Closing order partially filled on exchange']);
        events++;
        if(!fullyClosed){
         const protection=await db().query("SELECT stop_order_id,take_profit_order_id FROM trade_protection WHERE trade_id=$1 LIMIT 1",[row.parent_trade_id]);
         const pr=protection.rows[0];
         if(pr){
          const cancellation=await cancelProtectionOrderSet(x.record.name,x.credentials,row.symbol,[pr.stop_order_id,pr.take_profit_order_id]);
          await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',stop_order_id=CASE WHEN $2 THEN NULL ELSE stop_order_id END,take_profit_order_id=CASE WHEN $2 THEN NULL ELSE take_profit_order_id END,updated_at=now() WHERE trade_id=$1",[row.parent_trade_id,cancellation.confirmed]);
          await db().query("UPDATE trades SET state=CASE WHEN state='CLOSED' THEN state ELSE $2 END,updated_at=now() WHERE id=$1 AND state NOT IN ('CANCELED','CANCELLED','FAILED','REJECTED')",[row.parent_trade_id,protectionStateAfterPartialClose(cancellation.confirmed)]);
          const alertMessage=cancellation.confirmed?'Partial close filled: prior protection orders were canceled; protection must be re-established for the remaining quantity.':'CRITICAL: Partial close filled but cancellation of one or more prior protection orders could not be confirmed. Do not submit duplicate protection until reconciled.';
          await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,alertMessage,'PARTIAL_PROTECTION:'+row.parent_trade_id+':'+String(nextClosed)]);
         }else{
          await db().query("UPDATE trades SET state='PROTECTION_PENDING',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','FAILED','REJECTED')",[row.parent_trade_id]);
          await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,'Partial close filled, but DRO has no recorded protection set for the remaining position. Verify the exchange and establish protection before automated management resumes.','PARTIAL_PROTECTION_MISSING:'+row.parent_trade_id+':'+String(nextClosed)]);
         }
        }
        if(nextParentState==='CLOSED'){
         const protection=await db().query("SELECT stop_order_id,take_profit_order_id FROM trade_protection WHERE trade_id=$1 LIMIT 1",[row.parent_trade_id]);
         const pr=protection.rows[0];
         if(pr){
          const cancellation=await cancelProtectionOrderSet(x.record.name,x.credentials,row.symbol,[pr.stop_order_id,pr.take_profit_order_id]);
          await db().query("UPDATE trade_protection SET status=$2,updated_at=now() WHERE trade_id=$1",[row.parent_trade_id,cancellation.confirmed?'CLOSED':'RECONCILIATION_REQUIRED']);
          if(!cancellation.confirmed) await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[row.parent_trade_id,userId,'Position closed in the database, but exchange protection cancellation could not be confirmed. Verify the exchange immediately.','CLOSED_PROTECTION:'+row.parent_trade_id]);
         }
         await finalizeTradeOutcome(userId,row.parent_trade_id);
        }
       }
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
 // Protective orders are stored separately from entry-order lifecycle rows. Reconcile them explicitly
 // so a triggered/canceled stop or take-profit cannot leave a trade falsely marked PROTECTED.
 try{
  const protections=await db().query("SELECT p.trade_id,p.stop_order_id,p.take_profit_order_id,t.symbol,t.state AS trade_state,t.exchange_id FROM trade_protection p JOIN trades t ON t.id=p.trade_id WHERE t.user_id=$1 AND t.exchange_id=$2 AND p.status='PROTECTED' AND t.state NOT IN ('CLOSED','CANCELED','CANCELLED','REJECTED','FAILED','EXPIRED') ORDER BY p.updated_at ASC LIMIT 100",[userId,exchangeId]);
  for(const protection of protections.rows){
   try{
    if(!protection.stop_order_id||!protection.take_profit_order_id) throw new Error('One or more protection order IDs are missing.');
    const [stop,tp]=await Promise.all([
     exchangeManager.status(x.record.name,x.credentials,protection.symbol,String(protection.stop_order_id)),
     exchangeManager.status(x.record.name,x.credentials,protection.symbol,String(protection.take_profit_order_id))
    ]);
    const ss=String(stop?.status||stop?.orderStatus||'UNKNOWN').toUpperCase();
    const ts=String(tp?.status||tp?.orderStatus||'UNKNOWN').toUpperCase();
    const active=(s:string)=>isActiveProtectionStatus(s);
    if(active(ss)&&active(ts)){continue;}
    if(ss==='FILLED'||ts==='FILLED'){
     const siblingId=ss==='FILLED'?protection.take_profit_order_id:protection.stop_order_id;
     if(siblingId) await cancelProtectionOrderSet(x.record.name,x.credentials,protection.symbol,[siblingId]);
     await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[protection.trade_id]);
     await db().query("UPDATE trades SET state='RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','REJECTED','FAILED')",[protection.trade_id]);
     await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_TRIGGERED','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[protection.trade_id,userId,'A protective order was filled. DRO has stopped claiming the position is protected and requires exchange-position reconciliation before further automated actions.','PROTECTION_TRIGGERED:'+protection.trade_id]);
     await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[protection.trade_id,protection.trade_state,'RECONCILIATION_REQUIRED','PROTECTION_ORDER_FILLED','system','A stop-loss or take-profit order filled; reconcile the actual exchange position.',{stopStatus:ss,takeProfitStatus:ts}]);
     events++;
    }else{
     const activeIds=[active(ss)?protection.stop_order_id:null,active(ts)?protection.take_profit_order_id:null].filter(Boolean);
     if(activeIds.length) await cancelProtectionOrderSet(x.record.name,x.credentials,protection.symbol,activeIds);
     await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[protection.trade_id]);
     await db().query("UPDATE trades SET state='RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','REJECTED','FAILED')",[protection.trade_id]);
     await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[protection.trade_id,userId,'One or more protection orders are no longer confirmed active. Automated management is paused until the exchange state is reconciled.','PROTECTION_STATE_UNKNOWN:'+protection.trade_id]);
     errors.push(protection.symbol+': protection orders not both active ('+ss+'/'+ts+').');
    }
   }catch(e){
    await db().query("UPDATE trade_protection SET status='RECONCILIATION_REQUIRED',updated_at=now() WHERE trade_id=$1",[protection.trade_id]);
    await db().query("UPDATE trades SET state='RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1 AND state NOT IN ('CLOSED','CANCELED','CANCELLED','REJECTED','FAILED')",[protection.trade_id]);
    await db().query("INSERT INTO trade_alerts(trade_id,user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,'PROTECTION_REVIEW','CRITICAL',$3,$4) ON CONFLICT(user_id,dedupe_key) DO NOTHING",[protection.trade_id,userId,'Could not verify exchange protection orders. Automatic management is paused until connectivity and order state are checked.','PROTECTION_LOOKUP_FAILED:'+protection.trade_id]);
    errors.push(protection.symbol+': protection verification failed: '+(e instanceof Error?e.message:'unknown error'));
   }
  }
 }catch(e){errors.push('protection-sync:'+ (e instanceof Error?e.message:'query failed'));}
 const readyToFinalize=await db().query("SELECT t.id FROM trades t WHERE t.user_id=$1 AND t.exchange_id=$2 AND t.parent_trade_id IS NULL AND t.state='CLOSED' AND (UPPER(t.execution_mode)='PAPER' OR t.fees_complete=true) AND NOT EXISTS (SELECT 1 FROM trade_outcomes o WHERE o.trade_id=t.id) ORDER BY t.closed_at ASC LIMIT 100",[userId,exchangeId]);
 for(const row of readyToFinalize.rows){try{await finalizeTradeOutcome(userId,String(row.id));}catch(e){errors.push('outcome-finalization:'+String(row.id)+':'+(e instanceof Error?e.message:'failed'));}}
 return{checked:rows.rows.length,updated,events,open,terminal,errors,checkedAt:new Date().toISOString()};
}


/** Public single-phase entry point: every caller acquires the shared exchange lock. */
export async function reconcileOrderLifecycle(userId:string,exchangeId:string,symbol?:string):Promise<LifecycleSync>{
 return withExchangeReconciliationLock(userId,exchangeId,()=>reconcileOrderLifecycleUnlocked(userId,exchangeId,symbol));
}

/** Holds one lock across lifecycle sync, valuation and advisory exit evaluation. */
export async function runExchangeReconciliation(userId:string,exchangeId:string,symbol?:string){
 return withExchangeReconciliationLock(userId,exchangeId,async()=>{
  const lifecycle=await reconcileOrderLifecycleUnlocked(userId,exchangeId,symbol);
  const valuation=await syncActiveTradeValuationsUnlocked(userId,exchangeId,symbol);
  const exits=await evaluateTradeExits(userId,exchangeId,symbol);
  return {lifecycle,valuation,exits};
 });
}

export async function finalizeTradeOutcome(userId:string,tradeId:string){
 await ensureExchangeSchema();
 const r=await db().query('SELECT * FROM trades WHERE id=$1 AND user_id=$2',[tradeId,userId]); let t=r.rows[0]; if(!t||String(t.state)!=='CLOSED'||(String(t.execution_mode||'').toUpperCase()!=='PAPER'&&!Boolean(t.fees_complete))) return false;
 const unallocatedEntryFees=calculateUnallocatedEntryFees(num(t.fees)??0,num(t.fees_allocated)??0,Boolean(t.entry_fees_complete));
 if(hasMaterialFeeAdjustment(unallocatedEntryFees)){
  await db().query("UPDATE trades SET realized_pnl=COALESCE(realized_pnl,0)-$2,fees_allocated=COALESCE(fees_allocated,0)+$2,updated_at=now() WHERE id=$1 AND user_id=$3 AND state='CLOSED' AND entry_fees_complete=true",[tradeId,unallocatedEntryFees,userId]);
  const refreshed=await db().query('SELECT * FROM trades WHERE id=$1 AND user_id=$2',[tradeId,userId]);t=refreshed.rows[0];
 }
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
 const params:any[]=[userId,exchangeId]; let where="user_id=$1 AND exchange_id=$2 AND parent_trade_id IS NULL AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED')";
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

/** Public valuation sync is serialized with lifecycle reconciliation for the same exchange. */
export async function syncActiveTradeValuations(userId:string,exchangeId:string,symbol?:string){
 return withExchangeReconciliationLock(userId,exchangeId,()=>syncActiveTradeValuationsUnlocked(userId,exchangeId,symbol));
}
