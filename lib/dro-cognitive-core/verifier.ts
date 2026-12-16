import type { AnalystOpinion } from '../analyst-brain';
import { ANALYST_CONTRACTS, validateAnalystContractCoverage } from './analyst-contracts';
import type { EvidencePacket } from './evidence-registry';
import type { CriticReport } from './critic';
import type { synthesizeFamilyConsensus } from './family-consensus';
import type { ScenarioAssessment } from './scenario-adjudicator';
type Consensus = ReturnType<typeof synthesizeFamilyConsensus>;
export type ProposedAction = 'LONG'|'SHORT'|'NO_TRADE';
export type VerificationReport = {version:'dro-verifier-v1';status:'VERIFIED'|'DEGRADED'|'REJECTED';ok:boolean;veto:boolean;checks:Array<{code:string;passed:boolean;severity:'HIGH'|'MEDIUM'|'LOW';message:string}>};
export function verifyCognitiveDecision(input:{packet:EvidencePacket;opinions:AnalystOpinion[];consensus:Consensus;critic:CriticReport;scenarioAssessment?:ScenarioAssessment;action:ProposedAction;requiredEvidence?:string[]}):VerificationReport {
 const checks:VerificationReport['checks']=[];
 const add=(code:string,passed:boolean,severity:'HIGH'|'MEDIUM'|'LOW',message:string)=>checks.push({code,passed,severity,message});
 const coverage=validateAnalystContractCoverage();
 add('ANALYST_CONTRACT_COVERAGE',coverage.ok,'HIGH',coverage.ok?'All specialist roles have a declared contract.':'One or more analyst contracts are missing.');
 const missing=(input.requiredEvidence??[]).filter(key=>!input.packet.records.some(r=>r.key===key&&r.status==='VALID'));
 add('REQUIRED_EVIDENCE',missing.length===0,'HIGH',missing.length?'Missing valid evidence: '+missing.join(', '):'All decision-required evidence is valid.');
 add('PACKET_NOT_BLOCKED',input.packet.status!=='BLOCKED','HIGH',input.packet.status==='BLOCKED'?'Evidence packet is blocked.':'Evidence packet is not blocked.');
 const bad=input.opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id)).filter(x=>!Number.isFinite(x.score)||x.score < -100||x.score > 100||!Number.isFinite(x.confidence)||x.confidence<0||x.confidence>100||((x.score>=25&&x.direction!=='LONG')||(x.score<=-25&&x.direction!=='SHORT')||(x.score>-25&&x.score<25&&x.direction!=='NEUTRAL')));
 add('ANALYST_OUTPUT_BOUNDS',bad.length===0,'HIGH',bad.length?'Invalid or inconsistent analyst outputs: '+bad.map(x=>x.id).join(', '):'All specialist outputs are finite and directionally consistent.');
 const contractIds=new Set(ANALYST_CONTRACTS.map(x=>x.analystId));
 const unknown=input.opinions.filter(x=>!contractIds.has(x.id));
 add('NO_UNKNOWN_ANALYSTS',unknown.length===0,'MEDIUM',unknown.length?'Unknown analyst IDs: '+unknown.map(x=>x.id).join(', '):'All returned analyst IDs are registered.');
 if(input.action!=='NO_TRADE'){
  add('SCENARIO_COHERENCE',input.scenarioAssessment?.ok===true,'HIGH',input.scenarioAssessment?.ok?'Bull/bear scenario path is coherent with independent family consensus.':'Scenario path is missing, malformed or conflicts with the proposed direction.');
  add('FAMILY_DIVERSITY',input.consensus.activeFamilies>=2,'HIGH','A trade proposal requires at least two independent evidence families.');
  add('CONSENSUS_DIRECTION',input.consensus.direction===input.action,'HIGH','Trade direction must match family-balanced consensus.');
  add('DIRECTIONAL_AGREEMENT',input.consensus.agreement>=60,'HIGH','Directional family agreement must be at least 60%; current: '+input.consensus.agreement+'%.');
  add('DIRECTIONAL_COVERAGE',input.consensus.directionalCoverage>=50,'HIGH','At least half of effective family weight must support a directional view; current: '+input.consensus.directionalCoverage+'%.');
  add('CALIBRATED_CONFIDENCE',input.consensus.confidence>=50,'HIGH','Confidence after agreement and family-diversity discounts must be at least 50%; current: '+input.consensus.confidence+'%.');
  add('CRITIC_VETO',!input.critic.veto,'HIGH',input.critic.veto?'Critic raised a high-severity challenge.':'Critic did not issue a high-severity veto.');
 }
 const veto=checks.some(x=>!x.passed&&x.severity==='HIGH');
 const failed=checks.some(x=>!x.passed);
 return {version:'dro-verifier-v1',status:veto?'REJECTED':failed?'DEGRADED':'VERIFIED',ok:!failed,veto,checks};
}
