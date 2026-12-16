import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMarketEvidencePacket, applyAnalystEvidenceContracts } from '../lib/dro-cognitive-core/market-evidence-adapter';
import { ANALYSTS } from '../lib/analysts';
import type { AdvancedMarketData } from '../lib/market-advanced';

const now=Date.parse('2026-12-13T00:00:00Z');
const candle={openTime:now-120000,open:100,high:102,low:99,close:101,volume:10,closeTime:now-60001};
function marketData():AdvancedMarketData {
 return {
  symbol:'BTCUSDT',
  spot:{price:101,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[]},
  futures:{price:101,candles:[candle],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[{id:1,price:101,quantity:1,time:now-10000,isBuyerMaker:false}],fundingRate:0.0001,fundingTime:now+100000,openInterest:100,openInterestTime:now,liquidations:[]},
  microstructure:{spreadPct:null,orderBookImbalance:null,buyNotional:0,sellNotional:0,deltaNotional:0,tradeCount:1,liquidationBuyNotional:0,liquidationSellNotional:0,liquidationNetNotional:0},
  derivatives:{basisPct:null},
  sourceHealth:{'Binance Futures OHLCV':'healthy','Binance Futures Trades':'healthy','Binance Futures Funding':'healthy','Binance Futures Open Interest':'healthy','Binance Futures Liquidations':'degraded'},
  warnings:[],fetchedAt:new Date(now).toISOString(),
 };
}

test('analyst API evidence contracts cover all 33 roles and suppress unsupported votes',()=>{
 const packet=buildMarketEvidencePacket({data:marketData(),technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});
 const raw=ANALYSTS.map(a=>({id:a.id,name:a.name,thesis:'test',direction:'SHORT' as const,score:-80,confidence:95,evidence:[],conflicts:[],independentMethod:'test'}));
 const result=applyAnalystEvidenceContracts(raw,packet);
 assert.equal(result.opinions.length,33);
 assert.equal(new Set(result.opinions.map(x=>x.id)).size,33);
 assert.equal(result.eligible.length+result.noDataCount,30);
 assert.ok(result.eligible.every(x=>x.evidenceStatus==='READY'&&x.evidenceIds?.length));
 assert.ok(result.opinions.filter(x=>x.evidenceStatus==='NO_DATA').every(x=>x.direction==='NEUTRAL'&&x.score===0&&x.confidence===0));
});
