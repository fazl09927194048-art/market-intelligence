import {db,ensureExchangeSchema,getExchange} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';

type LocalTrade={id:string;symbol:string;side:string;state:string;remaining_quantity:unknown;filled_quantity:unknown;closed_quantity:unknown;original_quantity:unknown;protection_status?:string|null;stop_order_id?:string|null;take_profit_order_id?:string|null};
type RemotePosition={symbol?:string;positionAmt?:unknown;positionSide?:string;entryPrice?:unknown;markPrice?:unknown;unRealizedProfit?:unknown};
const n=(v:unknown)=>{const x=Number(v);return Number.isFinite(x)?x:0;};
const sideOf=(v:unknown)=>{const s=String(v||'').toUpperCase();return s==='BUY'||s==='LONG'?'LONG':s==='SELL'||s==='SHORT'?'SHORT':null;};
const keyOf=(symbol:string,side:string)=>symbol.toUpperCase()+':'+side;

export function compareFuturesPositions(localTrades:LocalTrade[],remotePositions:RemotePosition[],openOrders:any[]=[]){
 const local=new Map<string,{symbol:string;side:string;quantity:number;tradeIds:string[];trades:LocalTrade[]}>();
 for(const t of localTrades){
  const side=sideOf(t.side);if(!side)continue;
  const filled=Math.max(0,n(t.filled_quantity));const closed=Math.max(0,n(t.closed_quantity));
  const remaining=Math.max(0,n(t.remaining_quantity));
  const fallback=Math.max(0,filled-closed);
  const qty=remaining>0?remaining:fallback;
  if(qty<=1e-12)continue;
  const k=keyOf(t.symbol,side);const prior=local.get(k)||{symbol:t.symbol.toUpperCase(),side,quantity:0,tradeIds:[],trades:[]};
  prior.quantity+=qty;prior.tradeIds.push(t.id);prior.trades.push(t);local.set(k,prior);
 }
 const remote=new Map<string,{symbol:string;side:string;quantity:number;entryPrice:number|null;markPrice:number|null;unrealizedPnl:number|null}>();
 for(const p of remotePositions){
  const symbol=String(p.symbol||'').toUpperCase();const amount=n(p.positionAmt);if(!symbol||Math.abs(amount)<=1e-12)continue;
  const rawSide=String(p.positionSide||'BOTH').toUpperCase();
  const side=rawSide==='LONG'?'LONG':rawSide==='SHORT'?'SHORT':amount>0?'LONG':'SHORT';
  const k=keyOf(symbol,side);const prior=remote.get(k)||{symbol,side,quantity:0,entryPrice:null,markPrice:null,unrealizedPnl:null};
  prior.quantity+=Math.abs(amount);
  prior.entryPrice=n(p.entryPrice)>0?n(p.entryPrice):prior.entryPrice;
  prior.markPrice=n(p.markPrice)>0?n(p.markPrice):prior.markPrice;
  prior.unrealizedPnl=Number.isFinite(Number(p.unRealizedProfit))?n(p.unRealizedProfit):prior.unrealizedPnl;
  remote.set(k,prior);
 }
 const keys=new Set([...local.keys(),...remote.keys()]);
 const positions:any[]=[];
 for(const k of keys){
  const l=local.get(k),r=remote.get(k);const expected=l?.quantity||0,actual=r?.quantity||0;
  const tolerance=Math.max(1e-8,Math.max(expected,actual)*1e-6);
  const status=!l?'EXCHANGE_ONLY':!r?'DRO_ONLY':Math.abs(expected-actual)>tolerance?'QUANTITY_MISMATCH':'MATCHED';
  positions.push({symbol:(l||r)!.symbol,side:(l||r)!.side,localQuantity:expected,exchangeQuantity:actual,difference:actual-expected,tolerance,status,tradeIds:l?.tradeIds||[],entryPrice:r?.entryPrice??null,markPrice:r?.markPrice??null,unrealizedPnl:r?.unrealizedPnl??null});
 }
 const orderIds=new Set(openOrders.map(o=>String(o.orderId??o.id??'')).filter(Boolean));
 const isProtective=(o:any)=>{const type=String(o.type||'').toUpperCase();return o.reduceOnly===true||o.closePosition===true||['STOP','STOP_MARKET','STOP_LOSS','STOP_LOSS_LIMIT','TAKE_PROFIT','TAKE_PROFIT_MARKET','TAKE_PROFIT_LIMIT','TRAILING_STOP_MARKET'].includes(type);};
 const protectiveOrders=openOrders.filter(isProtective);
 const expectedProtection:string[]=[];const protectionIssues:any[]=[];
 for(const t of localTrades){
  const qty=Math.max(0,n(t.remaining_quantity)||Math.max(0,n(t.filled_quantity)-n(t.closed_quantity)));
  if(qty<=1e-12)continue;
  if(String(t.protection_status||'').toUpperCase()!=='PROTECTED')continue;
  const missing:string[]=[];
  if(!t.stop_order_id||!orderIds.has(String(t.stop_order_id)))missing.push('STOP');
  else expectedProtection.push(String(t.stop_order_id));
  if(!t.take_profit_order_id||!orderIds.has(String(t.take_profit_order_id)))missing.push('TAKE_PROFIT');
  else expectedProtection.push(String(t.take_profit_order_id));
  if(missing.length)protectionIssues.push({tradeId:t.id,symbol:t.symbol,missing,status:'PROTECTION_ORDER_MISSING'});
 }
 const expectedIds=new Set(expectedProtection);
 const untrackedProtectiveOrders=protectiveOrders.filter(o=>!expectedIds.has(String(o.orderId??o.id??''))).map(o=>({symbol:o.symbol,orderId:String(o.orderId??o.id??''),type:o.type,side:o.side,positionSide:o.positionSide||null}));
 const issues=[...positions.filter(p=>p.status!=='MATCHED').map(p=>({type:p.status,symbol:p.symbol,side:p.side,localQuantity:p.localQuantity,exchangeQuantity:p.exchangeQuantity,difference:p.difference})),...protectionIssues,...untrackedProtectiveOrders.map(o=>({type:'UNTRACKED_PROTECTIVE_ORDER',...o}))];
 return {accountType:'FUTURES',readOnly:true,positions,protection:{checked:localTrades.filter(t=>String(t.protection_status||'').toUpperCase()==='PROTECTED').length,issues:protectionIssues,untrackedOrders:untrackedProtectiveOrders},summary:{localPositions:local.size,exchangePositions:remote.size,matched:positions.filter(p=>p.status==='MATCHED').length,issues:issues.length},issues};
}

export async function buildExchangeReconciliationPreview(userId:string,exchangeId:string,symbol?:string){
 await ensureExchangeSchema();
 const x=await getExchange(userId,exchangeId);
 const params:any[]=[userId,exchangeId];
 let where="user_id=$1 AND exchange_id=$2 AND state NOT IN ('CLOSED','REJECTED','CANCELED','CANCELLED','EXPIRED','FAILED','EMERGENCY_CLOSED')";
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
 return {accountType:'SPOT',readOnly:true,exchange:{name:x.record.name,environment:x.record.environment,accountType:x.record.account_type},checkedAt:new Date().toISOString(),localOpenTrades:filteredTrades.map((t:any)=>({tradeId:t.id,symbol:t.symbol,side:t.side,remainingQuantity:n(t.remaining_quantity),state:t.state})),balances:filteredBalances.map((b:any)=>({asset:b.asset,free:n(b.free),locked:n(b.locked),total:n(b.free)+n(b.locked)})),note:'Spot asset balances are pooled with pre-existing holdings and cannot safely be attributed to individual DRO trades. This preview reports balances without claiming a position match.',issues:[],summary:{localOpenTrades:filteredTrades.length,assetsWithBalance:filteredBalances.length},dataSources:{balances:'Binance Spot account balances',openOrders:'Binance Spot openOrders',localTrades:'DRO PostgreSQL'},truncated:trades.rows.length>=500};
}
