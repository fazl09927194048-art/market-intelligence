import type { FamilyVote } from './family-consensus';

export type ScenarioPath = {id:string;probability:number};
export type ScenarioAssessment = {
 version:'dro-scenario-adjudicator-v1';
 status:'ALIGNED'|'CONFLICT'|'INSUFFICIENT';
 ok:boolean;
 action:'LONG'|'SHORT'|'NO_TRADE';
 dominant:'bull'|'base'|'bear'|null;
 probabilities:{bull:number;base:number;bear:number};
 directionalEdge:number;
 entropy:number|null;
 normalizedEntropy:number|null;
 separation:number;
 familyAlignment:boolean;
 reasons:string[];
};

/**
 * Adjudicates model-weighted paths against independent evidence-family consensus.
 * Scenario weights are not calibrated win probabilities; this layer checks internal
 * coherence and refuses to turn malformed or conflicting paths into trade approval.
 */
export function assessScenarioCoherence(input:{
 scenarios:ScenarioPath[];
 dominant:string;
 consensusDirection:'LONG'|'SHORT'|'NEUTRAL';
 action:'LONG'|'SHORT'|'NO_TRADE';
}):ScenarioAssessment {
 const reasons:string[]=[];
 const ids=input.scenarios.map(x=>x.id);
 const validIds=ids.length===3&&new Set(ids).size===3&&['bull','base','bear'].every(id=>ids.includes(id));
 const finite=input.scenarios.every(x=>Number.isFinite(x.probability)&&x.probability>=0&&x.probability<=100);
 const probabilities={bull:0,base:0,bear:0};
 for(const row of input.scenarios){
  if(row.id==='bull'||row.id==='base'||row.id==='bear')probabilities[row.id]=row.probability;
 }
 const sum=probabilities.bull+probabilities.base+probabilities.bear;
 const valid=validIds&&finite&&Math.abs(sum-100)<=1;
 if(!valid)reasons.push('Scenario distribution is malformed or does not sum to 100%.');
 const dominant=valid&&['bull','base','bear'].includes(input.dominant)?input.dominant as ScenarioAssessment['dominant']:null;
 if(valid&&!dominant)reasons.push('Dominant scenario identifier is not recognized.');
 const entropy=valid?(['bull','base','bear'] as const).reduce((total,id)=>{const p=probabilities[id]/100;return p>0?total-p*Math.log2(p):total;},0):null;
 const normalizedEntropy=entropy===null?null:entropy/Math.log2(3);
 const separation=valid?Math.max(probabilities.bull,probabilities.base,probabilities.bear)-Math.min(probabilities.bull,probabilities.base,probabilities.bear):0;
 const directionalEdge=probabilities.bull-probabilities.bear;
 const familyAlignment=input.action==='LONG'?input.consensusDirection==='LONG':input.action==='SHORT'?input.consensusDirection==='SHORT':true;
 if(input.action!=='NO_TRADE'&&!familyAlignment)reasons.push('Directional family consensus conflicts with the proposed trade.');
 if(input.action==='LONG'&&valid&&(dominant!=='bull'||probabilities.bull<40||directionalEdge<12))reasons.push('Bullish path is not sufficiently dominant over the bearish path.');
 if(input.action==='SHORT'&&valid&&(dominant!=='bear'||probabilities.bear<40||directionalEdge>-12))reasons.push('Bearish path is not sufficiently dominant over the bullish path.');
 if(input.action==='NO_TRADE')reasons.push('No-trade proposal does not require directional scenario approval.');
 const ok=input.action==='NO_TRADE'||(valid&&!!dominant&&familyAlignment&&reasons.length===0);
 return {version:'dro-scenario-adjudicator-v1',status:input.action==='NO_TRADE'?'INSUFFICIENT':!valid?'INSUFFICIENT':ok?'ALIGNED':'CONFLICT',ok,action:input.action,dominant,probabilities,directionalEdge:Number(directionalEdge.toFixed(2)),entropy:entropy===null?null:Number(entropy.toFixed(4)),normalizedEntropy:normalizedEntropy===null?null:Number(normalizedEntropy.toFixed(4)),separation:Number(separation.toFixed(2)),familyAlignment,reasons};
}
