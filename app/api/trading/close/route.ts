import {NextRequest,NextResponse} from 'next/server';
import crypto from 'node:crypto';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,getTradingRisk,audit,listExchanges,withExchangeReconciliationLock,ReconciliationLockUnavailableError} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {ensureExchangeSchema,db} from '@/lib/exchange/db';
import {createTradeForOrder,reconcileOrderLifecycle} from '@/lib/trade-lifecycle';

export const dynamic='force-dynamic';

function n(v:unknown){const x=Number(v);return Number.isFinite(x)?x:0}

async function postCloseUnlocked(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const b=await req.json();
  let exchangeId=String(b.exchangeId||'');
  const symbol=String(b.symbol||'').toUpperCase();
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)) return NextResponse.json({ok:false,error:'symbol is required.'},{status:400});
  const risk=await getTradingRisk(userId);
  if(risk.emergency_stop) return NextResponse.json({ok:false,error:'Emergency stop is active.'},{status:423});
  if(!exchangeId){
   const xs=await listExchanges(userId);
   if(xs.length!==1) return NextResponse.json({ok:false,error:'Select the exchange to close; multiple exchanges are connected.'},{status:409});
   exchangeId=String(xs[0].id);
  }
  const x=await getExchange(userId,exchangeId);
  if(x.record.name!=='binance') return NextResponse.json({ok:false,error:'Close-position execution is currently implemented for Binance.'},{status:501});
  if(!x.record.permissions?.trading) return NextResponse.json({ok:false,error:'Trading permission is disabled on this API key.'},{status:403});
  const pendingClose=await db().query("SELECT id,status,client_order_id FROM orders WHERE user_id=$1 AND exchange_id=$2 AND symbol=$3 AND side='SELL' AND type='MARKET' AND (left(client_order_id,10)='FLI_CLOSE_' OR left(client_order_id,8)='FLI_CMD_') AND status NOT IN ('FILLED','CANCELED','CANCELLED','REJECTED','EXPIRED','EXPIRED_IN_MATCH') LIMIT 1",[userId,exchangeId,symbol]);
  if(pendingClose.rows[0]) return NextResponse.json({ok:false,error:'A previous close order for this symbol is still unresolved. Reconcile before retrying.',code:'CLOSE_RECONCILIATION_REQUIRED'},{status:409,headers:{'Cache-Control':'no-store'}});

  const baseAsset=symbol.replace(/USDT$|USDC$|BUSD$|FDUSD$/,'');
  if(!baseAsset||baseAsset===symbol) return NextResponse.json({ok:false,error:'Unsupported quote asset for automatic spot close.'},{status:400});
  const balances=await exchangeManager.balance(x.record.name,x.credentials);
  const row=Array.isArray(balances)?balances.find((v:any)=>String(v?.asset||'').toUpperCase()===baseAsset):null;
  const available=n(row?.free);
  if(available<=0) return NextResponse.json({ok:false,error:'No available spot balance to close for '+symbol+'.'},{status:409});

  const intent={exchangeId,symbol,side:'SELL',type:'MARKET',quantity:available,reason:String(b.reason||'DRO user command')};
  const mode=String(risk.execution_mode||'PAPER').toUpperCase();
  if(mode==='PAPER') return NextResponse.json({ok:true,mode:'PAPER',action:'CLOSE_POSITION',intent,simulated:true});
  if(mode==='CONFIRM') return NextResponse.json({ok:true,mode:'CONFIRM',action:'CLOSE_POSITION',requiresConfirmation:true,intent,message:'Close intent created. Explicit confirmation is required before live submission.'},{status:202});
  if(mode!=='AUTONOMOUS') return NextResponse.json({ok:false,error:'Invalid execution mode.'},{status:500});
  if(!risk.autonomous_enabled) return NextResponse.json({ok:false,error:'AUTONOMOUS mode is disabled in risk settings.'},{status:403});
  if(process.env.FLI_LIVE_TRADING_ENABLED!=='true') return NextResponse.json({ok:false,error:'Live execution is locked by the server.'},{status:403});

  await ensureExchangeSchema();
  const clientOrderId='FLI_CLOSE_'+crypto.randomBytes(12).toString('hex');
  // Persist the client order id before contacting the exchange. If the network times out
  // after exchange acceptance, reconciliation can recover the remote order by this id.
  const reservation=await db().query("INSERT INTO orders(user_id,exchange_id,symbol,side,type,quantity,price,client_order_id,exchange_order_id,status,raw) VALUES($1,$2,$3,'SELL','MARKET',$4,NULL,$5,NULL,'SUBMITTING',$6) RETURNING id",[userId,exchangeId,symbol,available,clientOrderId,{submission:'reserved_before_exchange_call'}]);
  await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[reservation.rows[0].id,'CREATED','SUBMITTING','CLOSE_SUBMISSION_RESERVED',{clientOrderId}]);
  // Create the lifecycle record before exchange I/O so an accepted order can be
  // recovered even if the process loses its connection before the response is stored.
  const tradeId=await createTradeForOrder({userId,exchangeId,orderId:reservation.rows[0].id,clientOrderId,symbol,side:'SELL',executionMode:'AUTONOMOUS',quantity:available});
  await db().query("UPDATE trades SET state='CLOSING',exit_reason=$1,updated_at=now() WHERE id=$2",[intent.reason,tradeId]);
  await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[tradeId,'CREATED','CLOSING','CLOSE_SUBMISSION_RESERVED','DRO_TOOL',intent.reason,{clientOrderId}]);
  let result:any;
  try {
   result=await exchangeManager.createOrder(x.record.name,x.credentials,{symbol,side:'SELL',type:'MARKET',quantity:available.toString(),newOrderRespType:'FULL',clientOrderId});
  } catch(error) {
   const message=error instanceof Error?error.message:'Exchange submission outcome is unknown.';
   await db().query("UPDATE orders SET status='SUBMISSION_UNKNOWN',raw=$1,updated_at=now() WHERE id=$2",[{submission:'unknown',clientOrderId,error:message},reservation.rows[0].id]);
   await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[reservation.rows[0].id,'SUBMITTING','SUBMISSION_UNKNOWN','CLOSE_SUBMISSION_OUTCOME_UNKNOWN',{error:message}]);
   return NextResponse.json({ok:true,mode:'AUTONOMOUS',action:'CLOSE_POSITION',symbol,quantity:available,clientOrderId,tradeId,reconciliationRequired:true,message:'Exchange submission outcome is unknown. The reserved order and trade lifecycle records are retained; reconcile their status before any retry.'},{status:202,headers:{'Cache-Control':'no-store'}});
  }
  const status=String(result.status||'ACKNOWLEDGED').toUpperCase();
  const inserted=await db().query("UPDATE orders SET exchange_order_id=$1,status=$2,price=$3,raw=$4,updated_at=now() WHERE id=$5 RETURNING id",[String(result.orderId||''),status,Number(result.avgPrice||result.price)||null,result,reservation.rows[0].id]);
  await db().query("INSERT INTO order_events(order_id,from_status,to_status,event,raw) VALUES($1,$2,$3,$4,$5)",[inserted.rows[0].id,'SUBMITTING',status,'CLOSE_SUBMITTED',result]);
  await db().query("UPDATE trades SET exchange_order_id=$1,state='CLOSING',updated_at=now() WHERE id=$2",[String(result.orderId||''),tradeId]);
  await db().query("INSERT INTO trade_events(trade_id,previous_state,new_state,event,actor,reason,raw) VALUES($1,$2,$3,$4,$5,$6,$7)",[tradeId,'CLOSING','CLOSING','CLOSE_SUBMITTED','DRO_TOOL',intent.reason,result]);
  let verification:any=null;
  try{verification=await exchangeManager.status(x.record.name,x.credentials,symbol,String(result.orderId||''),clientOrderId);}catch{}
  await audit({userId,action:'CLOSE_POSITION',exchange:x.record.name,symbol,orderId:String(result.orderId||clientOrderId),source:'DRO_TOOL',result:'Position close submitted; verification attempted',status:status});
  return NextResponse.json({ok:true,mode:'AUTONOMOUS',action:'CLOSE_POSITION',symbol,side:'SELL',quantity:available,tradeId,order:result,verification,reason:intent.reason});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Close position failed'},{status:502})}
}

/** Serialize close submission; run follow-up reconciliation only after releasing the lock. */
export async function POST(req:NextRequest){
 try{
  const userId=await getSessionUserId();
  const body=await req.clone().json().catch(()=>({}));
  let exchangeId=String(body.exchangeId||'');
  if(!exchangeId){
   const xs=await listExchanges(userId);
   if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});
   exchangeId=String(xs[0].id);
  }
  const response=await withExchangeReconciliationLock(userId,exchangeId,()=>postCloseUnlocked(req));
  if(response.status<400){
   const payload=await response.clone().json().catch(()=>null);
   if(payload?.ok&&String(payload.mode||'').toUpperCase()==='AUTONOMOUS'){
    try{
     const sync=await reconcileOrderLifecycle(userId,exchangeId,String(payload.symbol||''));
     if(sync.errors?.length)return NextResponse.json({...payload,reconciliationRequired:true,reconciliation:sync,message:'Close was submitted; reconciliation reported unresolved exchange state. Do not send a duplicate close.'},{status:202,headers:{'Cache-Control':'no-store'}});
     if(payload.reconciliationRequired)return NextResponse.json({...payload,reconciliationRequired:false,reconciliation:sync,message:'The reserved close client order id was found and synchronized. Do not retry while the exchange order remains open.'},{status:200,headers:{'Cache-Control':'no-store'}});
    }catch(error){
     return NextResponse.json({...payload,reconciliationRequired:true,reconciliationError:error instanceof Error?error.message:'Reconciliation failed',message:'Close was submitted; reconciliation needs retry. Do not send a duplicate close.'},{status:202,headers:{'Cache-Control':'no-store'}});
    }
   }
  }
  return response;
 }catch(e){
  if(e instanceof ReconciliationLockUnavailableError)return NextResponse.json({ok:false,error:e.message,code:'RECONCILIATION_IN_PROGRESS'},{status:409,headers:{'Retry-After':'3','Cache-Control':'no-store'}});
  return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Close position failed'},{status:502});
 }
}
