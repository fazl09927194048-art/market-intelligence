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
}):EvidencePacket {
 const {data,symbol,timeframe}=input, now=input.nowMs??Date.now();
 const rows:EvidenceInput[]=[];
 const futuresHealth=data.sourceHealth['Binance Futures OHLCV'];
 const closedCandles=data.futures.candles.filter(c=>c.closeTime<=now);
 const lastClosed=closedCandles[closedCandles.length-1];
 if(lastClosed&&health(futuresHealth)!=='down'){
  rows.push({key:'futures.ohlcv',source:'binance-usdm-klines',providerId:'binance',symbol,timeframe,observedAt:lastClosed.closeTime,receivedAt:now,value:{open:lastClosed.open,high:lastClosed.high,low:lastClosed.low,close:lastClosed.close,volume:lastClosed.volume,openTime:lastClosed.openTime,closeTime:lastClosed.closeTime},sourceStatus:health(futuresHealth),provenance:['Binance USD-M Futures Kline','Closed candle only']});
  rows.push({key:'futures.volume',source:'binance-usdm-klines',providerId:'binance',symbol,timeframe,observedAt:lastClosed.closeTime,receivedAt:now,value:lastClosed.volume,unit:'base_asset',sourceStatus:health(futuresHealth),provenance:['Volume field from the same closed Futures candle']});
 }
 const tradeHealth=health(data.sourceHealth['Binance Futures Trades']);
 const latestTrade=data.futures.trades.filter(t=>validTime(t.time)!==null).sort((a,b)=>b.time-a.time)[0];
 if(latestTrade&&tradeHealth!=='down'){
  rows.push({key:'futures.trades',source:'binance-usdm-trades',providerId:'binance',symbol,observedAt:latestTrade.time,receivedAt:now,value:{count:data.futures.trades.length,latestTradeTime:latestTrade.time,latestPrice:latestTrade.price,latestQuantity:latestTrade.quantity},sourceStatus:tradeHealth,provenance:['Binance USD-M recent trades','Timestamp from exchange trade event']});
 }
 const independentVenues=data.independentVenues;
 if(independentVenues){
  for(const venue of [independentVenues.coinbase,independentVenues.kraken,independentVenues.bybit,independentVenues.okx]){
   const candle=venue.candles.filter(item=>item.closeTime<=now).sort((a,b)=>b.closeTime-a.closeTime)[0];
   if(!candle||venue.status==='down'||!validTime(venue.observedAt))continue;
   rows.push({
    key:'cross_venue.ohlcv',
    source:venue.source,
    providerId:venue.providerId,
    symbol,
    timeframe,
    observedAt:venue.observedAt,
    receivedAt:venue.receivedAt,
    value:{open:candle.open,high:candle.high,low:candle.low,close:candle.close,volume:candle.volume,openTime:candle.openTime,closeTime:candle.closeTime,quoteCurrency:venue.providerId==='coinbase'||venue.providerId==='kraken'?'USD':'USDT',marketType:'SPOT_REFERENCE'},
    unit:venue.providerId==='coinbase'||venue.providerId==='kraken'?'USD_reference_spot_candle':'USDT_reference_spot_candle',
    sourceStatus:venue.status,
    provenance:[venue.providerId+' public exchange OHLCV endpoint','Closed candle only','Independent USD-quoted Spot reference; not a Futures execution price'],
   });
  }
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
  maxAgeMsByKey:{'futures.ohlcv':Math.max(180_000,Number(input.technical?.confidence??0)*0+180_000),'futures.volume':180_000,'futures.trades':30_000,'news.verified':7_200_000,'cross_venue.ohlcv':180_000,'futures.open_interest_history':600_000,'futures.funding':32_400_000,'futures.liquidations':1_800_000},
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
