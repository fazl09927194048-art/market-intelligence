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
