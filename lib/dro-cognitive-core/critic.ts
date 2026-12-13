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
 const providerIds=new Set(packet.records.filter(x=>x.status==='VALID').map(x=>x.providerId||'unknown'));
 const independentSources=providerIds.size;
 if(independentSources<3)challenges.push({code:'LOW_SOURCE_DIVERSITY',severity:'HIGH',message:'Only '+independentSources+' independent valid provider(s) are represented; at least three are required before directional approval.',analystIds:[],evidenceIds:packet.records.filter(x=>x.status==='VALID').map(x=>x.id)});
 if(consensus.activeFamilies<3)challenges.push({code:'LOW_FAMILY_DIVERSITY',severity:consensus.activeFamilies<2?'HIGH':'MEDIUM',message:'Only '+consensus.activeFamilies+' evidence families currently contribute; the decision may be concentrated in a narrow evidence domain.',analystIds:[],evidenceIds:[]});
 const directional=opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id)&&x.direction!=='NEUTRAL');
 const dissent=directional.filter(x=>x.confidence>=80&&x.direction!==consensus.direction);
 if(dissent.length)challenges.push({code:'HIGH_CONFIDENCE_DISSENT',severity:dissent.some(x=>x.confidence>=90&&Math.abs(x.score)>=50)?'HIGH':'MEDIUM',message:'High-confidence specialists disagree with the family-level direction.',analystIds:dissent.map(x=>x.id),evidenceIds:[]});
 const largest=[...consensus.families].sort((a,b)=>b.weight-a.weight)[0];
 if(largest&&consensus.families.length>1&&largest.analystIds.length>=4)assumptions.push('The '+largest.family+' family contains several correlated roles; its influence is capped to one family contribution.');
 if(packet.coverage.degraded)assumptions.push('Degraded source records are contextual only and must not satisfy critical dependencies.');
 if(providerIds.has('unknown'))assumptions.push('Some evidence lacks an explicit provider identity and is grouped as unknown; it cannot inflate source diversity.');
 if(!packet.records.some(x=>x.key==='futures.liquidations'&&x.status==='VALID'))assumptions.push('Liquidation pressure is not verified by the current evidence packet.');
 if(!packet.records.some(x=>x.key==='futures.open_interest_history'&&x.status==='VALID'))assumptions.push('Open-interest change/acceleration is not verified by the current evidence packet.');
 const veto=challenges.some(x=>x.severity==='HIGH');
 return {version:'dro-critic-v1',status:veto?'CHALLENGE':challenges.length?'CAUTION':'CLEAR',challenges,assumptions,veto};
}
