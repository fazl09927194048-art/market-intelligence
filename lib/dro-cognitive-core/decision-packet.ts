import type { AnalystOpinion } from '../analyst-brain';
import type { EvidencePacket } from './evidence-registry';
import { synthesizeFamilyConsensus } from './family-consensus';
import { buildCriticReport } from './critic';
import { verifyCognitiveDecision, type ProposedAction } from './verifier';
import { assessScenarioCoherence, type ScenarioAssessment, type ScenarioPath } from './scenario-adjudicator';
import { evaluateDerivativesPressureGate, type DerivativesPressureGate } from './derivatives-pressure-gate';
import type { DerivativesPressureReport } from './derivatives-pressure-analyzer';

export type CognitiveDecisionPacket = {
 version:'dro-decision-v1';
 decisionId:string;
 createdAt:string;
 symbol:string;
 timeframe:string|null;
 proposedAction:ProposedAction;
 approvedAction:ProposedAction;
 consensus:ReturnType<typeof synthesizeFamilyConsensus>;
 critic:ReturnType<typeof buildCriticReport>;
 scenarioAssessment:ScenarioAssessment;
 verification:ReturnType<typeof verifyCognitiveDecision>;
 evidenceIds:string[];
 analystCount:number;
 governanceStatus:'APPROVED'|'VETOED'|'ABSTAINED';
 abstentionReasons:string[];
 derivativesPressureGate:DerivativesPressureGate;
};

function hash(value:string):string {let h=2166136261;for(let i=0;i<value.length;i++)h=Math.imul(h^value.charCodeAt(i),16777619);return(h>>>0).toString(36);}

/**
 * Builds an auditable proposal only. It does not submit orders, mutate positions,
 * enable autonomous execution or bypass the exchange/risk execution gates.
 */
export function evaluateCognitiveDecision(input:{
 packet:EvidencePacket;
 opinions:AnalystOpinion[];
 proposedAction:ProposedAction;
 requiredEvidence?:string[];
 scenarios?:{scenarios:ScenarioPath[];dominant:string};
 nowMs?:number;
 derivativesPressure?:{report:DerivativesPressureReport;generatedAt:number}|null;
}):CognitiveDecisionPacket {
 const consensus=synthesizeFamilyConsensus(input.opinions);
 const critic=buildCriticReport(input.opinions,input.packet,consensus);
 const scenarioAssessment=assessScenarioCoherence({scenarios:input.scenarios?.scenarios??[],dominant:input.scenarios?.dominant??'',consensusDirection:consensus.direction,action:input.proposedAction});
 const verification=verifyCognitiveDecision({packet:input.packet,opinions:input.opinions,consensus,critic,scenarioAssessment,action:input.proposedAction,requiredEvidence:input.requiredEvidence});
 const derivativesPressureGate=evaluateDerivativesPressureGate({report:input.derivativesPressure?.report??null,generatedAt:input.derivativesPressure?.generatedAt??null,symbol:input.packet.symbol,proposedAction:input.proposedAction,nowMs:input.nowMs});
 const approvedAction:ProposedAction=input.proposedAction!=='NO_TRADE'&&verification.ok&&!critic.veto&&!derivativesPressureGate.vetoesDirectionalProposal?input.proposedAction:'NO_TRADE';
 const abstentionReasons=[...new Set([
  ...(!verification.ok?verification.checks.filter(x=>!x.passed).map(x=>x.code+': '+x.message):[]),
  ...(critic.veto?critic.challenges.filter(x=>x.severity==='HIGH').map(x=>x.code+': '+x.message):[]),
  ...(derivativesPressureGate.vetoesDirectionalProposal?derivativesPressureGate.reasons.map(x=>'DERIVATIVES_PRESSURE_VETO: '+x):[]),
  ...(input.proposedAction==='NO_TRADE'?['The proposal is an explicit NO_TRADE abstention.']:[]),
 ])];
 const createdAt=new Date(input.nowMs??Date.now()).toISOString();
 const identity=[input.packet.symbol,input.packet.timeframe??'',createdAt,input.proposedAction,input.packet.records.map(x=>x.id).join(','),input.opinions.map(x=>x.id+':'+x.score+':'+x.confidence).join(',')].join('|');
 return {
  version:'dro-decision-v1',decisionId:'dro_'+hash(identity),createdAt,symbol:input.packet.symbol,timeframe:input.packet.timeframe,
  proposedAction:input.proposedAction,approvedAction,consensus,critic,scenarioAssessment,verification,
  evidenceIds:input.packet.records.filter(x=>x.status==='VALID').map(x=>x.id),
  analystCount:input.opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id)).length,
  derivativesPressureGate,
  governanceStatus:approvedAction!=='NO_TRADE'?'APPROVED':input.proposedAction==='NO_TRADE'?'ABSTAINED':verification.veto||critic.veto||derivativesPressureGate.vetoesDirectionalProposal?'VETOED':'ABSTAINED',
  abstentionReasons,
 };
}
