import {compareFuturesPositions} from './reconciliation-compare';
import {db,ensureExchangeSchema,getExchange} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';

type LocalTrade={id:string;symbol:string;side:string;state:string;remaining_quantity:unknown;filled_quantity:unknown;closed_quantity:unknown;original_quantity:unknown;protection_status?:string|null;stop_order_id?:string|null;take_profit_order_id?:string|null};
type RemotePosition={symbol?:string;positionAmt?:unknown;positionSide?:string;entryPrice?:unknown;markPrice?:unknown;unRealizedProfit?:unknown};
const n=(v:unknown)=>{const x=Number(v);return Number.isFinite(x)?x:0;};
const sideOf=(v:unknown)=>{const s=String(v||'').toUpperCase();return s==='BUY'||s==='LONG'?'LONG':s==='SELL'||s==='SHORT'?'SHORT':null;};
const keyOf=(symbol:string,side:string)=>symbol.toUpperCase()+':'+side;

export async function buildExchangeReconciliationPreview(userId:string,exchangeId:string,symbol?:string){
 await ensureExchangeSchema();
 const x=await getExchange(userId,exchangeId);
 const params:any[]=[userId,exchangeId];
 let where="t.user_id=$1 AND t.exchange_id=$2 AND t.parent_trade_id IS NULL AND t.state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED')";
 if(symbol){params.push(symbol.toUpperCase());where+=' AND symbol=$3';}
 const trades=await db().query(`SELECT t.id,t.symbol,t.side,t.state,t.remaining_quantity,t.filled_quantity,t.closed_quantity,t.original_quantity,p.status AS protection_status,p.stop_order_id,p.take_profit_order_id FROM trades t LEFT JOIN trade_protection p ON p.trade_id=t.id WHERE ${where} ORDER BY t.created_at DESC LIMIT 500`,params);
 const [positionData,openOrderData]=await Promise.all([exchangeManager.positions(x.record.name,x.credentials),exchangeManager.openOrders(x.record.name,x.credentials)]);
 const openOrders=Array.isArray(openOrderData)?openOrderData:[];
 const filteredTrades=symbol?trades.rows.filter(t=>String(t.symbol).toUpperCase()===symbol.toUpperCase()):trades.rows;
 if(String(x.record.account_type).toUpperCase()==='FUTURES'){
  const positions=Array.isArray(positionData?.positions)?positionData.positions:[];
  const filteredPositions=symbol?positions.filter((p:any)=>String(p.symbol||'').toUpperCase()===symbol.toUpperCase()):positions;
  const filteredOrders=symbol?openOrders.filter((o:any)=>String(o.symbol||'').toUpperCase()===symbol.toUpperCase()):openOrders;
  return {...compareFuturesPositions(filteredTrades,filteredPositions,filteredOrders),exchange:{name:x.record.name,environment:x.record.environment,accountType:x.record.account_type},checkedAt:new Date().toISOString(),dataSources:{positions:'Binance Futures positionRisk',openOrders:'Binance Futures openOrders',localTrades:'DRO PostgreSQL'},truncated:trades.rows.length>=500};
 }
 const balances=await exchangeManager.balance(x.record.name,x.credentials);
 const filteredBalances=Array.isArray(balances)?balances:[];
 const filteredSpotOrders=symbol?openOrders.filter((o:any)=>String(o.symbol||'').toUpperCase()===symbol.toUpperCase()):openOrders;
 return {accountType:'SPOT',readOnly:true,exchange:{name:x.record.name,environment:x.record.environment,accountType:x.record.account_type},checkedAt:new Date().toISOString(),localOpenTrades:filteredTrades.map((t:any)=>({tradeId:t.id,symbol:t.symbol,side:t.side,remainingQuantity:n(t.remaining_quantity),state:t.state})),balances:filteredBalances.map((b:any)=>({asset:b.asset,free:n(b.free),locked:n(b.locked),total:n(b.free)+n(b.locked)})),openOrders:filteredSpotOrders.map((o:any)=>({symbol:o.symbol,orderId:String(o.orderId??o.id??''),side:o.side,type:o.type,status:o.status,reduceOnly:Boolean(o.reduceOnly),closePosition:Boolean(o.closePosition)})),note:'Spot asset balances are pooled with pre-existing holdings and cannot safely be attributed to individual DRO trades. This preview reports balances and open orders without claiming a position match.',issues:[],summary:{localOpenTrades:filteredTrades.length,assetsWithBalance:filteredBalances.length,openOrders:filteredSpotOrders.length},dataSources:{balances:'Binance Spot account balances',openOrders:'Binance Spot openOrders',localTrades:'DRO PostgreSQL'},truncated:trades.rows.length>=500};
}
