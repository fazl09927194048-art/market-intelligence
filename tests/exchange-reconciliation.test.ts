import test from 'node:test';
import assert from 'node:assert/strict';
import {compareFuturesPositions} from '../lib/exchange/reconciliation-compare';

test('matches one-way Futures positions by signed side and quantity',()=>{
 const report=compareFuturesPositions([{id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:'0.02',filled_quantity:'0.02',closed_quantity:'0',original_quantity:'0.02',protection_status:'PROTECTED',stop_order_id:'10',take_profit_order_id:'11'}],[{symbol:'BTCUSDT',positionAmt:'0.02',positionSide:'BOTH',entryPrice:'60000',markPrice:'61000',unRealizedProfit:'20'}],[{symbol:'BTCUSDT',orderId:'10',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'0.02'},{symbol:'BTCUSDT',orderId:'11',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'0.02'}]);
 assert.equal(report.positions[0].status,'MATCHED');
 assert.equal(report.summary.issues,0);
});

test('matches Hedge Mode LONG and SHORT positions separately',()=>{
 const report=compareFuturesPositions([
  {id:'long',symbol:'ETHUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:2,filled_quantity:2,closed_quantity:0,original_quantity:2},
  {id:'short',symbol:'ETHUSDT',side:'SELL',state:'PROTECTED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1}
 ],[
  {symbol:'ETHUSDT',positionAmt:'2',positionSide:'LONG'},
  {symbol:'ETHUSDT',positionAmt:'-1',positionSide:'SHORT'}
 ]);
 assert.equal(report.positions.length,2);
 assert.ok(report.positions.every(p=>p.status==='MATCHED'));
});

test('detects local-only, exchange-only and quantity mismatches',()=>{
 const report=compareFuturesPositions([
  {id:'local',symbol:'BTCUSDT',side:'BUY',state:'FILLED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1},
  {id:'missing',symbol:'SOLUSDT',side:'SELL',state:'FILLED',remaining_quantity:3,filled_quantity:3,closed_quantity:0,original_quantity:3}
 ],[
  {symbol:'BTCUSDT',positionAmt:'0.5',positionSide:'BOTH'},
  {symbol:'XRPUSDT',positionAmt:'-100',positionSide:'BOTH'}
 ]);
 assert.deepEqual(report.positions.map(p=>p.status).sort(),['DRO_ONLY','EXCHANGE_ONLY','QUANTITY_MISMATCH']);
});

test('flags missing recorded protection and exchange protective orders not linked to DRO',()=>{
 const report=compareFuturesPositions([
  {id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'10',take_profit_order_id:'11'}
 ],[{symbol:'BTCUSDT',positionAmt:'1',positionSide:'BOTH'}],[
  {symbol:'BTCUSDT',orderId:10,type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'1'},
  {symbol:'BTCUSDT',orderId:12,type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'1'}
 ]);
 assert.equal(report.protection.issues[0].missing[0],'TAKE_PROFIT');
 assert.equal(report.protection.untrackedOrders[0].orderId,'12');
 assert.equal(report.summary.issues,2);
});

test('ignores zero-size exchange rows and already closed local quantity',()=>{
 const report=compareFuturesPositions([
  {id:'closed',symbol:'BTCUSDT',side:'BUY',state:'CLOSED',remaining_quantity:0,filled_quantity:1,closed_quantity:1,original_quantity:1}
 ],[{symbol:'BTCUSDT',positionAmt:'0',positionSide:'BOTH'}]);
 assert.equal(report.positions.length,0);
 assert.equal(report.summary.issues,0);
});

test('flags open local positions when protection is absent or not verified',()=>{
 const report=compareFuturesPositions([
  {id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTION_PENDING',remaining_quantity:0.1,filled_quantity:0.1,closed_quantity:0,original_quantity:0.1}
 ],[{symbol:'BTCUSDT',positionAmt:'0.1',positionSide:'BOTH'}]);
 assert.equal(report.protection.issues[0].status,'PROTECTION_RECORD_MISSING');
 assert.equal(report.summary.issues,1);
});

test('does not accept an ordinary reduce-only limit order as a stop-loss',()=>{
 const report=compareFuturesPositions([
  {id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'10',take_profit_order_id:'11'}
 ],[{symbol:'BTCUSDT',positionAmt:'1',positionSide:'BOTH'}],[
  {symbol:'BTCUSDT',orderId:'10',type:'LIMIT',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'1'},
  {symbol:'BTCUSDT',orderId:'11',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'1'}
 ]);
 assert.deepEqual(report.protection.issues[0].missing,['STOP']);
});

test('rejects protection orders with the wrong exit side or symbol',()=>{
 const report=compareFuturesPositions([
  {id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'10',take_profit_order_id:'11'}
 ],[{symbol:'BTCUSDT',positionAmt:'1',positionSide:'BOTH'}],[
  {symbol:'BTCUSDT',orderId:'10',type:'STOP_MARKET',side:'BUY',positionSide:'BOTH',status:'NEW',reduceOnly:true},
  {symbol:'ETHUSDT',orderId:'11',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true}
 ]);
 assert.deepEqual(report.protection.issues[0].missing,['STOP','TAKE_PROFIT']);
});

test('does not count child close-order trades as independent positions',()=>{
 const report=compareFuturesPositions([
  {id:'parent',symbol:'BTCUSDT',side:'BUY',state:'MONITORING',remaining_quantity:0.6,filled_quantity:1,closed_quantity:0.4,original_quantity:1},
  {id:'close-child',parent_trade_id:'parent',symbol:'BTCUSDT',side:'SELL',state:'FILLED',remaining_quantity:0,filled_quantity:0.4,closed_quantity:0,original_quantity:0.4}
 ],[{symbol:'BTCUSDT',positionAmt:'0.6',positionSide:'BOTH'}]);
 assert.equal(report.positions.length,1);
 assert.equal(report.positions[0].status,'MATCHED');
 assert.equal(report.positions[0].localQuantity,0.6);
});


test('does not treat child close-order trades as positions needing their own protection',()=>{
 const report=compareFuturesPositions([
  {id:'parent',symbol:'BTCUSDT',side:'BUY',state:'MONITORING',remaining_quantity:0.6,filled_quantity:1,closed_quantity:0.4,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'10',take_profit_order_id:'11'},
  {id:'close-child',parent_trade_id:'parent',symbol:'BTCUSDT',side:'SELL',state:'FILLED',remaining_quantity:0,filled_quantity:0.4,closed_quantity:0,original_quantity:0.4}
 ],[{symbol:'BTCUSDT',positionAmt:'0.6',positionSide:'BOTH'}],[
  {symbol:'BTCUSDT',orderId:'10',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'0.6'},
  {symbol:'BTCUSDT',orderId:'11',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'0.6'}
 ]);
 assert.equal(report.protection.checked,1);
 assert.equal(report.protection.issues.length,0);
});

test('requires exact LONG or SHORT positionSide for Hedge Mode protection',()=>{
 const report=compareFuturesPositions([
  {id:'long',symbol:'ETHUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:2,filled_quantity:2,closed_quantity:0,original_quantity:2,protection_status:'PROTECTED',stop_order_id:'20',take_profit_order_id:'21'}
 ],[{symbol:'ETHUSDT',positionAmt:'2',positionSide:'LONG'}],[
  {symbol:'ETHUSDT',orderId:'20',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'2'},
  {symbol:'ETHUSDT',orderId:'21',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'LONG',status:'NEW',reduceOnly:true,origQty:'2'}
 ]);
 assert.deepEqual(report.protection.issues[0].missing,['STOP']);
});


test('does not call a partially filled protective order fully active protection',()=>{
 const report=compareFuturesPositions([
  {id:'t1',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:1,filled_quantity:1,closed_quantity:0,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'30',take_profit_order_id:'31'}
 ],[{symbol:'BTCUSDT',positionAmt:'1',positionSide:'BOTH'}],[
  {symbol:'BTCUSDT',orderId:'30',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'PARTIALLY_FILLED',reduceOnly:true,origQty:'1'},
  {symbol:'BTCUSDT',orderId:'31',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'1'}
 ]);
 assert.deepEqual(report.protection.issues[0].missing,['STOP']);
});


test('requires protection quantity to match the remaining position exactly',()=>{
 const baseTrade={id:'p',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:0.5,filled_quantity:1,closed_quantity:0.5,original_quantity:1,protection_status:'PROTECTED',stop_order_id:'s',take_profit_order_id:'t'};
 const position=[{symbol:'BTCUSDT',positionAmt:'0.5',positionSide:'BOTH'}];
 const make=(qty:number)=>[
  {symbol:'BTCUSDT',orderId:'s',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:String(qty)},
  {symbol:'BTCUSDT',orderId:'t',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:String(qty)}
 ];
 assert.equal(compareFuturesPositions([baseTrade],position,make(0.5)).protection.issues.length,0);
 assert.deepEqual(compareFuturesPositions([baseTrade],position,make(0.6)).protection.issues[0].missing,['STOP','TAKE_PROFIT']);
 assert.deepEqual(compareFuturesPositions([baseTrade],position,make(0.4)).protection.issues[0].missing,['STOP','TAKE_PROFIT']);
});

test('uses normalized base quantity rather than Toobit contract count for protection coverage',()=>{
 const trade={id:'toobit',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:0.25,filled_quantity:0.25,closed_quantity:0,original_quantity:0.25,protection_status:'PROTECTED',stop_order_id:'s',take_profit_order_id:'t'};
 const position=[{symbol:'BTCUSDT',positionAmt:'0.25',positionSide:'BOTH'}];
 const orders=[
  {symbol:'BTCUSDT',orderId:'s',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'25',baseQuantity:0.25,quantityUnit:'CONTRACTS'},
  {symbol:'BTCUSDT',orderId:'t',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'BOTH',status:'NEW',reduceOnly:true,origQty:'25',baseQuantity:0.25,quantityUnit:'CONTRACTS'}
 ];
 assert.equal(compareFuturesPositions([trade],position,orders).protection.issues.length,0);
});


test('reconciles Toobit V2 full-position stop loss and exact-size take profit after native normalization',()=>{
 const trade={id:'toobit-v2',symbol:'BTCUSDT',side:'BUY',state:'PROTECTED',remaining_quantity:0.003,filled_quantity:0.003,closed_quantity:0,original_quantity:0.003,protection_status:'PROTECTED',stop_order_id:'sl-full',take_profit_order_id:'tp-sized'};
 const position=[{symbol:'BTCUSDT',positionAmt:'0.003',positionSide:'LONG'}];
 const orders=[
  {symbol:'BTCUSDT',orderId:'sl-full',type:'STOP_MARKET',side:'SELL',positionSide:'LONG',status:'NEW',reduceOnly:true,closePosition:true,origQty:'0',baseQuantity:null,quantityUnit:'BASE_ASSET'},
  {symbol:'BTCUSDT',orderId:'tp-sized',type:'TAKE_PROFIT_MARKET',side:'SELL',positionSide:'LONG',status:'NEW',reduceOnly:true,closePosition:false,origQty:'3',baseQuantity:0.003,quantityUnit:'BASE_ASSET'}
 ];
 const report=compareFuturesPositions([trade],position,orders);
 assert.equal(report.protection.issues.length,0);
 assert.equal(report.protection.untrackedOrders.length,0);
 assert.equal(report.summary.issues,0);
});
