import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMarketEvidencePacket,applyAnalystEvidenceContracts} from '../lib/dro-cognitive-core/market-evidence-adapter';
import {ANALYSTS} from '../lib/analysts';
import {buildEvidencePacket} from '../lib/dro-cognitive-core/evidence-registry';
import type {AdvancedMarketData} from '../lib/market-advanced';
const now=Date.parse('2026-12-13T00:00:00Z');
const candle={openTime:now-120000,open:100,high:102,low:99,close:101,volume:10,closeTime:now-60001};
function data():AdvancedMarketData{return{symbol:'BTCUSDT',spot:{price:101,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[]},futures:{price:101,candles:[candle],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[{id:1,price:101,quantity:1,time:now-10000,isBuyerMaker:false}],fundingRate:0.0001,fundingTime:now+100000,openInterest:100,openInterestTime:now,liquidations:[]},microstructure:{spreadPct:null,orderBookImbalance:null,buyNotional:0,sellNotional:0,deltaNotional:0,tradeCount:1,liquidationBuyNotional:0,liquidationSellNotional:0,liquidationNetNotional:0},derivatives:{basisPct:null},sourceHealth:{'Binance Futures OHLCV':'healthy','Binance Futures Trades':'healthy','Binance Futures Funding':'healthy','Binance Futures Open Interest':'healthy','Binance Futures Liquidations':'degraded'},warnings:[],fetchedAt:new Date(now).toISOString()};}
test('uses closed exchange candles and timestamped trades only',()=>{const p=buildMarketEvidencePacket({data:data(),technical:{confidence:80} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});assert.ok(p.records.some(x=>x.key==='futures.ohlcv'&&x.status==='VALID'));assert.ok(p.records.some(x=>x.key==='futures.trades'&&x.status==='VALID'));assert.equal(p.records.some(x=>x.key==='futures.price'),false);assert.equal(p.records.some(x=>x.key==='futures.funding'),false);assert.equal(p.records.some(x=>x.key==='futures.open_interest_history'),false);});
test('uses timeframe-aware freshness for closed higher-timeframe Futures candles',()=>{
 const d=data();
 const analysisNow=now+30*60_000;
 d.futures.candles=[{openTime:now-60*60_000,open:100,high:102,low:99,close:101,volume:10,closeTime:now-1}];
 const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1h',nowMs:analysisNow});
 assert.equal(p.records.find(x=>x.key==='futures.ohlcv')?.status,'VALID');
 assert.equal(p.records.find(x=>x.key==='futures.volume')?.status,'VALID');
});
test('accepts a fully closed calendar-month candle using its actual month length',()=>{
 const d=data();
 const openTime=Date.UTC(2026,10,1);
 const closeTime=Date.UTC(2026,11,1)-1;
 d.futures.candles=[{openTime,open:100,high:102,low:99,close:101,volume:10,closeTime}];
 const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1M',nowMs:now});
 assert.equal(p.records.find(x=>x.key==='futures.ohlcv')?.status,'VALID');
});
test('does not promote unverified RSS headlines to verified news',()=>{const p=buildMarketEvidencePacket({data:data(),technical:{} as any,news:[{title:'headline',source:'feed',publishedAt:new Date(now-1000).toISOString(),url:'https://example.com',category:'CRYPTO',assets:[],sentiment:'BULLISH',impact:'HIGH',freshnessMs:1000} as any],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});assert.equal(p.records[0]?.status,'VALID');const n=p.records.find(x=>x.key==='news.verified');assert.equal(n?.status,'DEGRADED');});
test('does not manufacture evidence when Futures candles or trades are unavailable',()=>{const d=data();d.futures.candles=[];d.futures.trades=[];d.sourceHealth['Binance Futures OHLCV']='down';d.sourceHealth['Binance Futures Trades']='down';const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});assert.equal(p.records.length,0);});

test('analysts without their declared dependencies abstain and cannot enter memory or family voting',()=>{const p=buildMarketEvidencePacket({data:data(),technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});const raw=ANALYSTS.map(a=>({id:a.id,name:a.name,thesis:'test',direction:'LONG' as const,score:75,confidence:90,evidence:[],conflicts:[],independentMethod:'test'}));const result=applyAnalystEvidenceContracts(raw,p);assert.equal(result.opinions.length,33);assert.ok(result.eligible.every(x=>x.evidenceStatus==='READY'));assert.ok(result.eligible.every(x=>!['critic','verifier','consensus'].includes(x.id)));assert.ok(result.noDataCount>0);assert.ok(result.opinions.filter(x=>x.evidenceStatus==='NO_DATA').every(x=>x.score===0&&x.confidence===0&&x.direction==='NEUTRAL'&&(x.missingEvidence?.length??0)>0));});
test('a governance meta-role is never treated as an eligible directional specialist',()=>{const p=buildMarketEvidencePacket({data:data(),technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});const raw=ANALYSTS.map(a=>({id:a.id,name:a.name,thesis:'test',direction:'LONG' as const,score:75,confidence:90,evidence:[],conflicts:[],independentMethod:'test'}));const result=applyAnalystEvidenceContracts(raw,p);assert.ok(!result.eligible.some(x=>x.id==='critic'||x.id==='verifier'||x.id==='consensus'));assert.equal(result.opinions.find(x=>x.id==='critic')?.evidenceStatus,'READY');});

test('enforces each analyst contract freshness budget instead of one shared packet threshold',()=>{const observedAt=now-4*60_000;const p=buildEvidencePacket([{key:'futures.ohlcv',source:'binance-usdm-klines',providerId:'binance',symbol:'BTCUSDT',timeframe:'1m',observedAt,receivedAt:now,value:{open:100,high:102,low:99,close:101,volume:10},sourceStatus:'healthy'}],'BTCUSDT','1m',{nowMs:now,maxAgeMsByKey:{'futures.ohlcv':20*60_000}});const raw=['trend','swing'].map(id=>({id,name:id,thesis:'test',direction:'LONG' as const,score:75,confidence:90,evidence:[],conflicts:[],independentMethod:'test'}));const result=applyAnalystEvidenceContracts(raw,p);assert.equal(result.opinions.find(x=>x.id==='trend')?.evidenceStatus,'NO_DATA');assert.equal(result.opinions.find(x=>x.id==='swing')?.evidenceStatus,'READY');assert.ok(result.opinions.find(x=>x.id==='trend')?.missingEvidence?.includes('futures.ohlcv'));});

test('records batch receipt time separately from analysis time for latency measurement',()=>{
 const d=data();
 d.fetchedAt=new Date(now-2_500).toISOString();
 const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});
 const candleRecord=p.records.find(x=>x.key==='futures.ohlcv');
 const tradeRecord=p.records.find(x=>x.key==='futures.trades');
 const volumeRecord=p.records.find(x=>x.key==='futures.volume');
 assert.equal(candleRecord?.receivedAt,new Date(now-2_500).toISOString());
 assert.equal(candleRecord?.processingDelayMs,2_500);
 assert.equal(volumeRecord?.receivedAt,new Date(now-2_500).toISOString());
 assert.equal(volumeRecord?.processingDelayMs,2_500);
 assert.equal(tradeRecord?.processingDelayMs,2_500);
});

test('invalid market batch receipt timestamps cannot be silently replaced with analysis time',()=>{
 const d=data();
 d.fetchedAt='not-a-date';
 const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});
 assert.equal(p.records.find(x=>x.key==='futures.ohlcv')?.status,'INVALID');
 assert.equal(p.records.find(x=>x.key==='futures.trades')?.status,'INVALID');
});


test('adds synchronized Futures depth as short-lived source-timestamped evidence',()=>{
 const d=data();
 const depth={healthy:true,status:'synchronized',lastUpdateId:9001,lastReceivedAtMs:now-120,bids:[{price:100,quantity:2}],asks:[{price:101,quantity:3}]};
 const p=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now,futuresDepth:depth});
 const record=p.records.find(x=>x.key==='futures.orderbook');
 assert.equal(record?.status,'VALID');
 assert.equal(record?.processingDelayMs,120);
 assert.equal(record?.value && (record.value as any).lastUpdateId,9001);
});

test('does not manufacture Futures depth evidence for unhealthy or stale collectors',()=>{
 const d=data();
 const base={healthy:true,status:'synchronized',lastUpdateId:9001,lastReceivedAtMs:now-120,bids:[{price:100,quantity:2}],asks:[{price:101,quantity:3}]};
 const unhealthy=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now,futuresDepth:{...base,healthy:false}});
 const stale=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now,futuresDepth:{...base,lastReceivedAtMs:now-6_000}});
 assert.equal(unhealthy.records.some(x=>x.key==='futures.orderbook'),false);
 assert.equal(stale.records.some(x=>x.key==='futures.orderbook'),false);
 const crossed=buildMarketEvidencePacket({data:d,technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now,futuresDepth:{...base,bids:[{price:102,quantity:1}],asks:[{price:101,quantity:1}]}});
 assert.equal(crossed.records.some(x=>x.key==='futures.orderbook'),false);
});

test('contract registry covers all 33 declared analyst roles without admitting NO_DATA votes',()=>{
 const p=buildMarketEvidencePacket({data:data(),technical:{} as any,news:[],scenarios:[],symbol:'BTCUSDT',timeframe:'1m',nowMs:now});
 const raw=ANALYSTS.map(a=>({id:a.id,name:a.name,thesis:'test',direction:'SHORT' as const,score:-80,confidence:95,evidence:[],conflicts:[],independentMethod:'test'}));
 const result=applyAnalystEvidenceContracts(raw,p);
 assert.equal(result.opinions.length,33);
 assert.equal(new Set(result.opinions.map(x=>x.id)).size,33);
 assert.equal(result.eligible.length+result.noDataCount,30);
 assert.ok(result.eligible.every(x=>x.evidenceStatus==='READY'&&x.evidenceIds?.length));
 assert.ok(result.opinions.filter(x=>x.evidenceStatus==='NO_DATA').every(x=>x.direction==='NEUTRAL'&&x.score===0&&x.confidence===0));
});
