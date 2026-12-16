import type { AdvancedMarketData } from '../market-advanced';
import type { TechnicalAnalysis } from '../technical';
import type { NewsItem } from '../news-intelligence';
import type { EvidenceInput, EvidencePacket } from './evidence-registry';
import type { AnalystOpinion } from '../analyst-brain';
import { getAnalystContract } from './analyst-contracts';
import { buildEvidencePacket } from './evidence-registry';
import type { DerivativesPressureSnapshot } from './derivatives-pressure-service';

function health(value:'healthy'|'degraded'|'down'|undefined):'healthy'|'degraded'|'down' {
 return value==='healthy'||value==='degraded'||value==='down'?value:'down';
}
function validTime(value:number|null|undefined):number|null {
 return typeof value==='number'&&Number.isFinite(value)&&value>0?value:null;
}
function timeframeDurationMs(timeframe:string):number|null {
 const match=/^(\d+)(s|m|h|d|w|M)$/.exec(timeframe);
 if(!match)return null;
 const amount=Number(match[1]);
 const unit=match[2];
 if(!Number.isSafeInteger(amount)||amount<=0)return null;
 const unitMs={s:1_000,m:60_000,h:3_600_000,d:86_400_000,w:604_800_000,M:2_678_400_000}[unit as 's'|'m'|'h'|'d'|'w'|'M'];
 const duration=amount*unitMs;
 return Number.isSafeInteger(duration)&&duration>0?duration:null;
}
function timeframeFreshnessMs(timeframe:string):number {
 const duration=timeframe==='1M'?32*86_400_000:timeframeDurationMs(timeframe);
 return duration===null?180_000:Math.max(180_000,duration+30_000);
}
function isClosedTimeframeCandle(candle:{openTime:number;closeTime:number},timeframe:string):boolean {
 if(!Number.isSafeInteger(candle.openTime)||!Number.isSafeInteger(candle.closeTime))return false;
 if(timeframe==='1M'){
  const open=new Date(candle.openTime);
  const next=new Date(Date.UTC(open.getUTCFullYear(),open.getUTCMonth()+1,1));
  return open.getUTCDate()===1&&open.getUTCHours()===0&&open.getUTCMinutes()===0&&
   open.getUTCSeconds()===0&&open.getUTCMilliseconds()===0&&candle.closeTime===next.getTime()-1;
 }
 const duration=timeframeDurationMs(timeframe);
 return duration!==null&&candle.closeTime===candle.openTime+duration-1;
}

/**
 * Converts only source-timestamped observations into evidence.
 * Snapshot-only fields without an exchange observation timestamp are intentionally
 * omitted rather than assigned a fabricated timestamp.
 */
export function buildMarketEvidencePacket(input:{
 data:AdvancedMarketData;
 technical:TechnicalAnalysis;
 news:NewsItem[];
 scenarios:unknown;
 symbol:string;
 timeframe:string;
 nowMs?:number;
 derivativesPressure?:DerivativesPressureSnapshot|null;
 futuresDepth?:{healthy:boolean;status:string;lastUpdateId:number|null;lastReceivedAtMs:number|null;bids:Array<{price:number;quantity:number}>;asks:Array<{price:number;quantity:number}>}|null;
}):EvidencePacket {
 const {data,symbol,timeframe}=input, now=input.nowMs??Date.now();
 // fetchedAt is the local completion/receipt time of the market-data batch; do not
 // replace it with analysis time, otherwise receive-to-analysis latency is hidden.
 const parsedMarketReceivedAt=Date.parse(data.fetchedAt);
 const marketReceivedAt=Number.isFinite(parsedMarketReceivedAt)&&parsedMarketReceivedAt>0?parsedMarketReceivedAt:Number.NaN;
 const rows:EvidenceInput[]=[];
 const futuresHealth=data.sourceHealth['Binance Futures OHLCV'];
 const candleFreshnessMs=timeframeFreshnessMs(timeframe);
 const closedCandles=data.futures.candles.filter(c=>
  Number.isSafeInteger(c.openTime)&&Number.isSafeInteger(c.closeTime)&&
  c.closeTime<=now&&isClosedTimeframeCandle(c,timeframe)&&
  now-c.closeTime<=candleFreshnessMs&&
  [c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite)&&
  c.open>0&&c.high>=Math.max(c.open,c.close)&&c.low<=Math.min(c.open,c.close)&&
  c.high>=c.low&&c.volume>=0
 );
 const lastClosed=closedCandles[closedCandles.length-1];
 if(lastClosed&&health(futuresHealth)!=='down'){
  rows.push({key:'futures.ohlcv',source:'binance-usdm-klines',providerId:'binance',symbol,timeframe,observedAt:lastClosed.closeTime,receivedAt:marketReceivedAt,value:{open:lastClosed.open,high:lastClosed.high,low:lastClosed.low,close:lastClosed.close,volume:lastClosed.volume,openTime:lastClosed.openTime,closeTime:lastClosed.closeTime},sourceStatus:health(futuresHealth),provenance:['Binance USD-M Futures Kline','Closed candle only']});
  rows.push({key:'futures.volume',source:'binance-usdm-klines',providerId:'binance',symbol,timeframe,observedAt:lastClosed.closeTime,receivedAt:marketReceivedAt,value:lastClosed.volume,unit:'base_asset',sourceStatus:health(futuresHealth),provenance:['Volume field from the same closed Futures candle']});
 }
 const tradeHealth=health(data.sourceHealth['Binance Futures Trades']);
 const latestTrade=data.futures.trades.filter(t=>validTime(t.time)!==null).sort((a,b)=>b.time-a.time)[0];
 if(latestTrade&&tradeHealth!=='down'){
  rows.push({key:'futures.trades',source:'binance-usdm-trades',providerId:'binance',symbol,observedAt:latestTrade.time,receivedAt:marketReceivedAt,value:{count:data.futures.trades.length,latestTradeTime:latestTrade.time,latestPrice:latestTrade.price,latestQuantity:latestTrade.quantity},sourceStatus:tradeHealth,provenance:['Binance USD-M recent trades','Timestamp from exchange trade event']});
 }
 const independentVenues=data.independentVenues;
 if(independentVenues){
  for(const venue of [independentVenues.coinbase,independentVenues.kraken,independentVenues.bybit,independentVenues.okx]){
   const candle=venue.candles.filter(item=>
    Number.isSafeInteger(item.openTime)&&Number.isSafeInteger(item.closeTime)&&
    item.closeTime<=now&&isClosedTimeframeCandle(item,timeframe)&&
    now-item.closeTime<=candleFreshnessMs&&
    [item.open,item.high,item.low,item.close,item.volume].every(Number.isFinite)&&
    item.open>0&&item.high>=Math.max(item.open,item.close)&&item.low<=Math.min(item.open,item.close)&&
    item.high>=item.low&&item.volume>=0
   ).sort((a,b)=>b.closeTime-a.closeTime)[0];
   if(!candle||venue.status==='down'||!validTime(venue.receivedAt)||venue.observedAt!==candle.closeTime)continue;
   rows.push({
    key:'cross_venue.ohlcv',
    source:venue.source,
    providerId:venue.providerId,
    symbol,
    timeframe,
    observedAt:candle.closeTime,
    receivedAt:venue.receivedAt,
    value:{open:candle.open,high:candle.high,low:candle.low,close:candle.close,volume:candle.volume,openTime:candle.openTime,closeTime:candle.closeTime,quoteCurrency:venue.providerId==='coinbase'||venue.providerId==='kraken'?'USD':'USDT',marketType:'SPOT_REFERENCE'},
    unit:venue.providerId==='coinbase'||venue.providerId==='kraken'?'USD_reference_spot_candle':'USDT_reference_spot_candle',
    sourceStatus:venue.status,
    provenance:[venue.providerId+' public exchange OHLCV endpoint','Closed candle only','Independent USD-quoted Spot reference; not a Futures execution price'],
   });
  }
 }
 const depth = input.futuresDepth;
 const validDepthLevels = (levels: Array<{price:number;quantity:number}>, bid: boolean) =>
  Array.isArray(levels) && levels.length > 0 && levels.every((level,index) =>
   Number.isFinite(level.price) && level.price > 0 &&
   Number.isFinite(level.quantity) && level.quantity > 0 &&
   (index === 0 || (bid ? levels[index-1].price >= level.price : levels[index-1].price <= level.price))
  );
 if (depth && depth.healthy && depth.status === 'synchronized' &&
     depth.lastUpdateId !== null && Number.isSafeInteger(depth.lastUpdateId) && depth.lastUpdateId >= 0 &&
     depth.lastReceivedAtMs !== null && Number.isSafeInteger(depth.lastReceivedAtMs) &&
     depth.lastReceivedAtMs > 0 && now >= depth.lastReceivedAtMs && now - depth.lastReceivedAtMs <= 5_000 &&
     validDepthLevels(depth.bids,true) && validDepthLevels(depth.asks,false) &&
     depth.bids[0].price < depth.asks[0].price) {
  rows.push({
   key:'futures.orderbook',
   source:'binance-usdm-diff-depth-local-book',
   providerId:'binance',
   symbol,
   observedAt:depth.lastReceivedAtMs,
   receivedAt:depth.lastReceivedAtMs,
   value:{
    lastUpdateId:depth.lastUpdateId,
    bestBid:depth.bids[0].price,
    bestAsk:depth.asks[0].price,
    bidLevels:depth.bids.length,
    askLevels:depth.asks.length,
    bidNotional:depth.bids.reduce((sum,level)=>sum+level.price*level.quantity,0),
    askNotional:depth.asks.reduce((sum,level)=>sum+level.price*level.quantity,0),
   },
   unit:'USDT_orderbook_local_depth',
   sourceStatus:'healthy',
   provenance:['Binance USD-M diff-depth local book','Sequence synchronized against REST snapshot','Local receive timestamp; exchange event timestamp is not persisted'],
  });
 }
 const derivatives = input.derivativesPressure;
 if (derivatives && derivatives.report.symbol === symbol.trim().toUpperCase()) {
  const observations = derivatives.evidenceObservations;
  const report = derivatives.report;
  if (observations.openInterestAt !== null && report.metrics.openInterestChangePct !== null) {
   rows.push({key:'futures.open_interest_history',source:'binance-usdm-open-interest-statistics',providerId:'binance',symbol,
    observedAt:observations.openInterestAt,receivedAt:derivatives.generatedAt,
    value:{changePct:report.metrics.openInterestChangePct,points:derivatives.coverage.openInterest.points,period:'5m'},
    unit:'percent_change',sourceStatus:'healthy',provenance:['Persisted Binance USD-M historical open-interest observations','Complete ingestion receipt window required']});
  }
  if (observations.fundingAt !== null && report.metrics.fundingRate !== null) {
   rows.push({key:'futures.funding',source:'binance-usdm-funding-history',providerId:'binance',symbol,
    observedAt:observations.fundingAt,receivedAt:derivatives.generatedAt,
    value:{rate:report.metrics.fundingRate,ratePercent:report.metrics.fundingPercent,events:derivatives.coverage.funding.events},
    unit:'funding_rate',sourceStatus:'healthy',provenance:['Persisted Binance USD-M funding history','Complete 24-hour ingestion receipt window required']});
  }
  if (observations.liquidationAt !== null && derivatives.sourceHealth.liquidationStream === 'HEALTHY' && derivatives.coverage.liquidations.observedEvents > 0) {
   rows.push({key:'futures.liquidations',source:'binance-usdm-force-order-snapshots',providerId:'binance',symbol,
    observedAt:observations.liquidationAt,receivedAt:derivatives.generatedAt,
    value:{observedEvents:derivatives.coverage.liquidations.observedEvents,longNotional:report.metrics.longLiquidationNotional,shortNotional:report.metrics.shortLiquidationNotional,coverage:'THROTTLED_SNAPSHOTS'},
    unit:'quote_notional_snapshot',sourceStatus:'healthy',provenance:['Persisted Binance forceOrder liquidation snapshots','Throttled snapshots; not complete historical coverage','Healthy per-symbol collector heartbeat']});
  }
 }
 const newsHealth=input.news.length?'healthy':'down';
 for(const item of input.news.slice(0,30)){
  const published=Date.parse(item.publishedAt);
  if(!Number.isFinite(published)||published>now+5_000)continue;
  // RSS headlines are useful context but are not treated as verified news evidence.
  rows.push({key:'news.verified',source:'rss-unverified:'+item.source,providerId:'rss:'+item.source.trim().toLowerCase().replace(/[^a-z0-9.-]+/g,'-'),symbol,observedAt:published,receivedAt:now,value:{title:item.title,url:item.url,source:item.source,sentiment:item.sentiment,impact:item.impact},sourceStatus:'degraded',provenance:['RSS headline; publisher/body verification not performed']});
 }
 const packet=buildEvidencePacket(rows,symbol,timeframe,{
  nowMs:now,
  maxAgeMsByKey:{'futures.ohlcv':candleFreshnessMs,'futures.volume':candleFreshnessMs,'futures.trades':30_000,'news.verified':7_200_000,'cross_venue.ohlcv':candleFreshnessMs,'futures.open_interest_history':600_000,'futures.funding':32_400_000,'futures.liquidations':1_800_000,'futures.orderbook':5_000},
 });
 return packet;
}

export function applyAnalystEvidenceContracts(opinions:AnalystOpinion[],packet:EvidencePacket):{opinions:AnalystOpinion[];eligible:AnalystOpinion[];noDataCount:number} {
 const annotated=opinions.map(opinion=>{
  const contract=getAnalystContract(opinion.id);
  if(!contract||contract.roleType==='GOVERNANCE')return {...opinion,evidenceStatus:'READY' as const,evidenceIds:[]};
  const meetsContractFreshness=(record:EvidencePacket['records'][number],key:string)=>{
   const maxAgeMs=contract.maxAgeMs[key as keyof typeof contract.maxAgeMs];
   return record.key===key&&record.status==='VALID'&&(maxAgeMs===undefined||(record.ageMs!==null&&record.ageMs<=maxAgeMs));
  };
  const missing=contract.requiredEvidence.filter(key=>!packet.records.some(record=>meetsContractFreshness(record,key)));
  const evidenceIds=packet.records.filter(record=>contract.requiredEvidence.some(key=>meetsContractFreshness(record,key))).map(record=>record.id);
  if(missing.length===0)return {...opinion,evidenceStatus:'READY' as const,evidenceIds,missingEvidence:[]};
  return {...opinion,direction:'NEUTRAL' as const,score:0,confidence:0,evidenceStatus:'NO_DATA' as const,evidenceIds,missingEvidence:missing,conflicts:[...opinion.conflicts,'Cognitive Core NO_DATA: required evidence unavailable or not source-verified ('+missing.join(', ')+').']};
 });
 const eligible=annotated.filter(opinion=>opinion.evidenceStatus==='READY'&&getAnalystContract(opinion.id)?.roleType==='SPECIALIST');
 return {opinions:annotated,eligible,noDataCount:annotated.filter(opinion=>opinion.evidenceStatus==='NO_DATA').length};
}
