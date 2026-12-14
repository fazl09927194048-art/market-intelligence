import type { AnalystOpinion } from '../analyst-brain';
import type { EvidencePacket } from './evidence-registry';
import type { synthesizeFamilyConsensus } from './family-consensus';
type Consensus = ReturnType<typeof synthesizeFamilyConsensus>;
export type CriticChallenge = {code:string;severity:'HIGH'|'MEDIUM'|'LOW';message:string;analystIds:string[];evidenceIds:string[]};
export type CriticReport = {version:'dro-critic-v1';status:'CLEAR'|'CAUTION'|'CHALLENGE';challenges:CriticChallenge[];assumptions:string[];veto:boolean};
export function buildCriticReport(opinions:AnalystOpinion[],packet:EvidencePacket,consensus:Consensus):CriticReport {
 const challenges:CriticChallenge[]=[], assumptions:string[]=[];
 if(packet.status==='BLOCKED'||packet.requiredMissing.length){
  challenges.push({code:'CRITICAL_EVIDENCE_MISSING',severity:'HIGH',message:'At least one required evidence dependency is missing, stale, invalid or degraded.',analystIds:[],evidenceIds:[]});
 }
 const critical=packet.records.filter(x=>['STALE','INVALID','MISSING','DUPLICATE'].includes(x.status));
 if(critical.length)challenges.push({code:'EVIDENCE_QUALITY_FAILURE',severity:critical.some(x=>x.status!=='DUPLICATE')?'HIGH':'MEDIUM',message:critical.length+' evidence records failed integrity/freshness or duplicate checks.',analystIds:[],evidenceIds:critical.map(x=>x.id)});
 const canonicalProviderId=(value:string):string|null=>{
  const normalized=value.trim().toLowerCase();
  if(!normalized||normalized==='unknown'||normalized==='n/a'||normalized==='na')return null;
  // Venue/product suffixes identify endpoints, not independent data owners.
  // Collapse aliases such as binance-spot, binance_usdm and binance:trades.
  const root=normalized.split(/[:/_-]/,1)[0]?.trim();
  return root&&root!=='unknown'&&root!=='na'?root:null;
 };
 const validProviders=packet.records.filter(x=>x.status==='VALID').map(x=>canonicalProviderId(x.providerId)).filter((x):x is string=>x!==null);
 const providerIds=new Set(validProviders);
 const independentSources=providerIds.size;
 if(independentSources<3)challenges.push({code:'LOW_SOURCE_DIVERSITY',severity:'HIGH',message:'Only '+independentSources+' independent valid provider(s) are represented after endpoint aliases are consolidated; at least three are required before directional approval.',analystIds:[],evidenceIds:packet.records.filter(x=>x.status==='VALID').map(x=>x.id)});
 const venueCloses=packet.records.filter(record=>record.key==='cross_venue.ohlcv'&&record.status==='VALID'&&(record.unit==='USD_reference_spot_candle'||record.unit==='USDT_reference_spot_candle')&&record.value&&typeof record.value==='object'&&typeof (record.value as Record<string,unknown>).close==='number')
  .map(record=>({providerId:canonicalProviderId(record.providerId),close:Number((record.value as Record<string,unknown>).close),id:record.id,observedAt:record.observedAt?Date.parse(record.observedAt):NaN,timeframe:record.timeframe,unit:record.unit}))
  .filter((record):record is {providerId:string;close:number;id:string;observedAt:number;timeframe:string|null;unit:string}=>record.providerId!==null&&Number.isFinite(record.close)&&record.close>0&&Number.isFinite(record.observedAt));
 const byQuoteCurrency=new Map<string,typeof venueCloses>();
 for(const record of venueCloses){const bucket=byQuoteCurrency.get(record.unit)??[];bucket.push(record);byQuoteCurrency.set(record.unit,bucket);}
 for(const [unit,records] of byQuoteCurrency){
  const unique=[...new Map(records.map(record=>[record.providerId,record])).values()];
  if(unique.length<2)continue;
  const timestamps=unique.map(record=>record.observedAt),timeframes=new Set(unique.map(record=>record.timeframe));
  const timestampSkewMs=Math.max(...timestamps)-Math.min(...timestamps);
  if(timeframes.size>1||timestampSkewMs>2_000){
   challenges.push({code:'CROSS_VENUE_TIMESTAMP_MISMATCH',severity:'MEDIUM',message:'Independent '+unit+' Spot reference candles are not synchronized (timestamp skew '+timestampSkewMs+' ms); price divergence is not evaluated until matching observations arrive.',analystIds:[],evidenceIds:unique.map(record=>record.id)});
  }else{
   const prices=unique.map(record=>record.close);
   const divergence=(Math.max(...prices)-Math.min(...prices))/((Math.max(...prices)+Math.min(...prices))/2);
   if(divergence>0.02)challenges.push({code:'CROSS_VENUE_PRICE_DIVERGENCE',severity:'HIGH',message:'Independent '+unit+' Spot reference venues disagree by '+(divergence*100).toFixed(2)+'%; cross-venue price divergence exceeds the 2.00% safety threshold.',analystIds:[],evidenceIds:unique.map(record=>record.id)});
  }
 }
 if(consensus.activeFamilies<3)challenges.push({code:'LOW_FAMILY_DIVERSITY',severity:consensus.activeFamilies<2?'HIGH':'MEDIUM',message:'Only '+consensus.activeFamilies+' evidence families currently contribute; the decision may be concentrated in a narrow evidence domain.',analystIds:[],evidenceIds:[]});
 const directional=opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id)&&x.direction!=='NEUTRAL');
 const dissent=directional.filter(x=>x.confidence>=80&&x.direction!==consensus.direction);
 if(dissent.length)challenges.push({code:'HIGH_CONFIDENCE_DISSENT',severity:dissent.some(x=>x.confidence>=90&&Math.abs(x.score)>=50)?'HIGH':'MEDIUM',message:'High-confidence specialists disagree with the family-level direction.',analystIds:dissent.map(x=>x.id),evidenceIds:[]});
 const largest=[...consensus.families].sort((a,b)=>b.weight-a.weight)[0];
 if(largest&&consensus.families.length>1&&largest.analystIds.length>=4)assumptions.push('The '+largest.family+' family contains several correlated roles; its influence is capped to one family contribution.');
 if(packet.coverage.degraded)assumptions.push('Degraded source records are contextual only and must not satisfy critical dependencies.');
 if(validProviders.length<packet.records.filter(x=>x.status==='VALID').length)assumptions.push('Some valid evidence lacks a usable provider identity; it is excluded from independent-source diversity.');
 if(!packet.records.some(x=>x.key==='futures.liquidations'&&x.status==='VALID'))assumptions.push('Liquidation pressure is not verified by the current evidence packet.');
 if(!packet.records.some(x=>x.key==='futures.open_interest_history'&&x.status==='VALID'))assumptions.push('Open-interest change/acceleration is not verified by the current evidence packet.');
 const veto=challenges.some(x=>x.severity==='HIGH');
 return {version:'dro-critic-v1',status:veto?'CHALLENGE':challenges.length?'CAUTION':'CLEAR',challenges,assumptions,veto};
}
