import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateDynamicRisk} from '../lib/dynamic-risk-engine';

function input(sourceHealth:Record<string,'healthy'|'degraded'|'down'>){
 return {
  risk:{max_daily_loss_usd:100,max_position_usd:1000,max_order_usd:500},
  advanced:{
   symbol:'BTCUSDT',fetchedAt:new Date().toISOString(),
   spot:{price:100,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[]},
   futures:{price:100,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[],fundingRate:0,fundingTime:null,openInterest:100,openInterestTime:Date.now(),liquidations:[]},
   microstructure:{spreadPct:0.01,orderBookImbalance:0,buyNotional:1000,sellNotional:1000,deltaNotional:0,tradeCount:10,liquidationBuyNotional:0,liquidationSellNotional:0,liquidationNetNotional:0},
   derivatives:{basisPct:0},sourceHealth,warnings:[],
  },
  technical:{volatility:{regime:'NORMAL',atrPercent:1},structure:{support:95,resistance:105}},
  side:'BUY' as const,entry:100,stop:98,takeProfit:104,confidence:85,
  dailyRealizedLoss:0,openExposure:0,symbolExposure:0,consecutiveLosses:0,
 };
}

test('optional source outage does not block otherwise valid dynamic risk sizing',()=>{
 const result=calculateDynamicRisk(input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy','Binance Spot Price':'down','Binance Futures Liquidations':'degraded'}) as any);
 assert.equal(result.allowed,true);
});

test('missing critical Futures price blocks dynamic risk sizing',()=>{
 const result=calculateDynamicRisk(input({'Binance Futures Price':'down','Binance Futures OHLCV':'healthy'}) as any);
 assert.equal(result.allowed,false);
 assert.ok(result.blocks.some(x=>x.includes('critical Futures')));
});

test('missing critical Futures candles blocks dynamic risk sizing',()=>{
 const result=calculateDynamicRisk(input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'down'}) as any);
 assert.equal(result.allowed,false);
});


test('blocks a long trade when stop-loss is at or above entry',()=>{
 const above=calculateDynamicRisk({...input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'}),stop:101} as any);
 const equal=calculateDynamicRisk({...input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'}),stop:100} as any);
 assert.equal(above.allowed,false);
 assert.ok(above.blocks.some(x=>x.includes('Long stop-loss')));
 assert.equal(equal.allowed,false);
});

test('blocks a short trade when stop-loss is at or below entry',()=>{
 const base=input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'});
 const below=calculateDynamicRisk({...base,side:'SELL',stop:99,takeProfit:96} as any);
 const equal=calculateDynamicRisk({...base,side:'SELL',stop:100,takeProfit:96} as any);
 assert.equal(below.allowed,false);
 assert.ok(below.blocks.some(x=>x.includes('Short stop-loss')));
 assert.equal(equal.allowed,false);
});

test('blocks take-profit levels placed on the wrong side of entry',()=>{
 const long=calculateDynamicRisk({...input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'}),takeProfit:99} as any);
 const base=input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'});
 const short=calculateDynamicRisk({...base,side:'SELL',stop:102,takeProfit:101} as any);
 assert.equal(long.allowed,false);
 assert.ok(long.blocks.some(x=>x.includes('Long take-profit')));
 assert.equal(short.allowed,false);
 assert.ok(short.blocks.some(x=>x.includes('Short take-profit')));
});

test('allows correctly oriented long and short protection levels',()=>{
 const base=input({'Binance Futures Price':'healthy','Binance Futures OHLCV':'healthy'});
 const long=calculateDynamicRisk(base as any);
 const short=calculateDynamicRisk({...base,side:'SELL',stop:102,takeProfit:96} as any);
 assert.equal(long.allowed,true);
 assert.equal(short.allowed,true);
});
