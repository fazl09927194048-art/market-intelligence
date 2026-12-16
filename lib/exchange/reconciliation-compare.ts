type LocalTrade={id:string;parent_trade_id?:string|null;symbol:string;side:string;state:string;remaining_quantity:unknown;filled_quantity:unknown;closed_quantity:unknown;original_quantity:unknown;protection_status?:string|null;stop_order_id?:string|null;take_profit_order_id?:string|null};
type RemotePosition={symbol?:string;positionAmt?:unknown;positionSide?:string;entryPrice?:unknown;markPrice?:unknown;unRealizedProfit?:unknown};
const n=(v:unknown)=>{const x=Number(v);return Number.isFinite(x)?x:0;};
const sideOf=(v:unknown)=>{const s=String(v||'').toUpperCase();return s==='BUY'||s==='LONG'?'LONG':s==='SELL'||s==='SHORT'?'SHORT':null;};
const keyOf=(symbol:string,side:string)=>symbol.toUpperCase()+':'+side;
const truthy=(v:unknown)=>v===true||String(v).toLowerCase()==='true';
const STOP_TYPES=new Set(['STOP','STOP_MARKET','STOP_LOSS','STOP_LOSS_LIMIT','TRAILING_STOP_MARKET']);
const TP_TYPES=new Set(['TAKE_PROFIT','TAKE_PROFIT_MARKET','TAKE_PROFIT_LIMIT']);

export function compareFuturesPositions(localTrades:LocalTrade[],remotePositions:RemotePosition[],openOrders:any[]=[]){
 const local=new Map<string,{symbol:string;side:string;quantity:number;tradeIds:string[];trades:LocalTrade[]}>();
 for(const t of localTrades){
  // Child trades are exit orders, not independent positions. Counting them as
  // positions reverses the side and creates false exchange-vs-ledger mismatches.
  if(t.parent_trade_id)continue;
  const side=sideOf(t.side);if(!side)continue;
  const filled=Math.max(0,n(t.filled_quantity));const closed=Math.max(0,n(t.closed_quantity));
  const remaining=Math.max(0,n(t.remaining_quantity));const fallback=Math.max(0,filled-closed);
  const qty=remaining>0?remaining:fallback;if(qty<=1e-12)continue;
  const k=keyOf(t.symbol,side);const prior=local.get(k)||{symbol:t.symbol.toUpperCase(),side,quantity:0,tradeIds:[],trades:[]};
  prior.quantity+=qty;prior.tradeIds.push(t.id);prior.trades.push(t);local.set(k,prior);
 }
 const remote=new Map<string,{symbol:string;side:string;quantity:number;entryPrice:number|null;markPrice:number|null;unrealizedPnl:number|null;positionSide:string}>();
 for(const p of remotePositions){
  const symbol=String(p.symbol||'').toUpperCase();const amount=n(p.positionAmt);if(!symbol||Math.abs(amount)<=1e-12)continue;
  const rawSide=String(p.positionSide||'BOTH').toUpperCase();
  const side=rawSide==='LONG'?'LONG':rawSide==='SHORT'?'SHORT':amount>0?'LONG':'SHORT';
  const k=keyOf(symbol,side);const prior=remote.get(k)||{symbol,side,quantity:0,entryPrice:null,markPrice:null,unrealizedPnl:null,positionSide:rawSide};
  prior.quantity+=Math.abs(amount);
  if(rawSide==='LONG'||rawSide==='SHORT')prior.positionSide=rawSide;
  prior.entryPrice=n(p.entryPrice)>0?n(p.entryPrice):prior.entryPrice;
  prior.markPrice=n(p.markPrice)>0?n(p.markPrice):prior.markPrice;
  prior.unrealizedPnl=Number.isFinite(Number(p.unRealizedProfit))?n(p.unRealizedProfit):prior.unrealizedPnl;
  remote.set(k,prior);
 }
 const keys=new Set([...local.keys(),...remote.keys()]);const positions:any[]=[];
 for(const k of keys){
  const l=local.get(k),r=remote.get(k);const expected=l?.quantity||0,actual=r?.quantity||0;
  const tolerance=Math.max(1e-8,Math.max(expected,actual)*1e-6);
  const status=!l?'EXCHANGE_ONLY':!r?'DRO_ONLY':Math.abs(expected-actual)>tolerance?'QUANTITY_MISMATCH':'MATCHED';
  positions.push({symbol:(l||r)!.symbol,side:(l||r)!.side,localQuantity:expected,exchangeQuantity:actual,difference:actual-expected,tolerance,status,tradeIds:l?.tradeIds||[],entryPrice:r?.entryPrice??null,markPrice:r?.markPrice??null,unrealizedPnl:r?.unrealizedPnl??null});
 }

 const findOrder=(id:string|null|undefined)=>id?openOrders.find(o=>String(o.orderId??o.id??'')===String(id)):undefined;
 const isExpectedProtection=(order:any,trade:LocalTrade,kind:'STOP'|'TAKE_PROFIT')=>{
  if(!order)return false;
  const type=String(order.type||'').toUpperCase();
  if(!(kind==='STOP'?STOP_TYPES:TP_TYPES).has(type))return false;
  const side=sideOf(trade.side),expectedExitSide=side==='LONG'?'SELL':side==='SHORT'?'BUY':null;
  if(!side||!expectedExitSide||String(order.side||'').toUpperCase()!==expectedExitSide)return false;
  if(String(order.symbol||'').toUpperCase()!==String(trade.symbol||'').toUpperCase())return false;
  const positionSide=String(order.positionSide||'BOTH').toUpperCase();
  const exchangePositionSide=remote.get(keyOf(trade.symbol,side))?.positionSide||'BOTH';
  // Hedge Mode protection must target the exact position leg; BOTH is only valid in One-way Mode.
  if(exchangePositionSide==='LONG'||exchangePositionSide==='SHORT'){if(positionSide!==exchangePositionSide)return false;}
  else if(positionSide!=='BOTH')return false;
  if(!truthy(order.reduceOnly)&&!truthy(order.closePosition))return false;
  const status=String(order.status||'NEW').toUpperCase();
  if(!['NEW','PENDING_NEW','ACKNOWLEDGED'].includes(status))return false;
  if(!truthy(order.closePosition)){
   // Toobit algo protection reports origQty in contracts and the adapter
   // supplies baseQuantity after applying the verified contract multiplier.
   const orderQty=Number(order.baseQuantity??order.origQty??order.quantity);
   const remaining=Math.max(0,n(trade.remaining_quantity)||Math.max(0,n(trade.filled_quantity)-n(trade.closed_quantity)));
   const quantityTolerance=Math.max(1e-10,remaining*1e-8);
   // Protection must cover exactly the remaining exposure; accepting an
   // oversized order can conceal a stale/incorrect protection configuration.
   if(!Number.isFinite(orderQty)||Math.abs(orderQty-remaining)>quantityTolerance)return false;
  }
  return true;
 };
 const protectiveOrders=openOrders.filter(o=>{
  const type=String(o.type||'').toUpperCase();
  return truthy(o.reduceOnly)||truthy(o.closePosition)||STOP_TYPES.has(type)||TP_TYPES.has(type);
 });
 const expectedProtection:string[]=[],protectionIssues:any[]=[];
 for(const t of localTrades){
  if(t.parent_trade_id)continue;
  const qty=Math.max(0,n(t.remaining_quantity)||Math.max(0,n(t.filled_quantity)-n(t.closed_quantity)));
  if(qty<=1e-12)continue;
  const protectionStatus=String(t.protection_status||'').toUpperCase();
  if(protectionStatus!=='PROTECTED'){
   protectionIssues.push({tradeId:t.id,symbol:t.symbol,missing:['VERIFIED_PROTECTION_SET'],status:protectionStatus?'PROTECTION_NOT_VERIFIED':'PROTECTION_RECORD_MISSING'});
   continue;
  }
  const missing:string[]=[];
  const stop=findOrder(t.stop_order_id),takeProfit=findOrder(t.take_profit_order_id);
  if(!isExpectedProtection(stop,t,'STOP'))missing.push('STOP');else expectedProtection.push(String(t.stop_order_id));
  if(!isExpectedProtection(takeProfit,t,'TAKE_PROFIT'))missing.push('TAKE_PROFIT');else expectedProtection.push(String(t.take_profit_order_id));
  if(missing.length)protectionIssues.push({tradeId:t.id,symbol:t.symbol,missing,status:'PROTECTION_ORDER_MISSING'});
 }
 const expectedIds=new Set(expectedProtection);
 const untrackedProtectiveOrders=protectiveOrders.filter(o=>!expectedIds.has(String(o.orderId??o.id??''))).map(o=>({symbol:o.symbol,orderId:String(o.orderId??o.id??''),type:o.type,side:o.side,positionSide:o.positionSide||null}));
 const issues=[...positions.filter(p=>p.status!=='MATCHED').map(p=>({type:p.status,symbol:p.symbol,side:p.side,localQuantity:p.localQuantity,exchangeQuantity:p.exchangeQuantity,difference:p.difference})),...protectionIssues,...untrackedProtectiveOrders.map(o=>({...o,type:'UNTRACKED_PROTECTIVE_ORDER'}))];
 return {accountType:'FUTURES',readOnly:true,positions,protection:{checked:localTrades.filter(t=>!t.parent_trade_id&&Math.max(0,n(t.remaining_quantity)||Math.max(0,n(t.filled_quantity)-n(t.closed_quantity)))>1e-12).length,issues:protectionIssues,untrackedOrders:untrackedProtectiveOrders},summary:{localPositions:local.size,exchangePositions:remote.size,matched:positions.filter(p=>p.status==='MATCHED').length,issues:issues.length},issues};
}
