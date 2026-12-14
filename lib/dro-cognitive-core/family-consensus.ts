import type { AnalystOpinion } from '../analyst-brain';

export type EvidenceFamily =
 | 'price_structure' | 'momentum_volatility' | 'flow_microstructure'
 | 'derivatives' | 'news_macro' | 'cross_asset' | 'asset_context'
 | 'horizon_forecast' | 'risk_context';

export type FamilyVote = {
 family: EvidenceFamily;
 analystIds: string[];
 score: number;
 confidence: number;
 reliability: number;
 weight: number;
 direction: 'LONG'|'SHORT'|'NEUTRAL';
 effectiveWeight: number;
};

const FAMILY_BY_ANALYST:Record<string,EvidenceFamily>={
 trend:'price_structure',structure:'price_structure',breakout:'price_structure',pattern:'price_structure',fibonacci:'price_structure',support:'price_structure',resistance:'price_structure',
 momentum:'momentum_volatility','mean-reversion':'momentum_volatility',volatility:'momentum_volatility',
 volume:'flow_microstructure',liquidity:'flow_microstructure',orderflow:'flow_microstructure',scalp:'flow_microstructure',
 futures:'derivatives',funding:'derivatives',oi:'derivatives',liquidation:'derivatives',
 sentiment:'news_macro',news:'news_macro',event:'news_macro',macro:'news_macro',
 correlation:'cross_asset',altcoin:'cross_asset',
 btc:'asset_context',eth:'asset_context',onchain:'asset_context',
 swing:'horizon_forecast',forecast:'horizon_forecast',
 risk:'risk_context',
};
const FAMILY_WEIGHT:Record<EvidenceFamily,number>={
 price_structure:1,momentum_volatility:.9,flow_microstructure:1.05,derivatives:1,
 news_macro:.75,cross_asset:.8,asset_context:.75,horizon_forecast:.7,risk_context:.45,
};
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
const direction=(score:number):FamilyVote['direction']=>score>=25?'LONG':score<=-25?'SHORT':'NEUTRAL';

function weightedMedian(rows:Array<{score:number;weight:number}>):number {
 const sorted=[...rows].sort((a,b)=>a.score-b.score);
 const total=sorted.reduce((sum,row)=>sum+row.weight,0);
 if(total<=0)return 0;
 let cumulative=0;
 for(const row of sorted){cumulative+=row.weight;if(cumulative>=total/2)return row.score;}
 return sorted.at(-1)?.score??0;
}

export function getEvidenceFamily(analystId:string):EvidenceFamily|null {
 return FAMILY_BY_ANALYST[analystId]??null;
}

/**
 * Family-balanced consensus:
 * - correlated analysts are collapsed into one evidence-family vote;
 * - a weighted median limits the influence of a single extreme family;
 * - confidence is discounted when directional agreement or family coverage is weak.
 * Historical reliability is bounded and applied once, at family level.
 */
export function synthesizeFamilyConsensus(opinions:AnalystOpinion[]) {
 const groups=new Map<EvidenceFamily,AnalystOpinion[]>();
 for(const opinion of opinions){
  if(['critic','verifier','consensus'].includes(opinion.id)||opinion.evidenceStatus==='NO_DATA'||opinion.confidence<=0)continue;
  const family=getEvidenceFamily(opinion.id);
  if(!family)continue;
  const group=groups.get(family)??[];
  group.push(opinion);groups.set(family,group);
 }
 const families:FamilyVote[]=[];
 for(const [family,items] of groups){
  const rows=items.map(opinion=>{
   const learnedWeight=clamp(Number(opinion.memory?.currentWeight??1),.55,1.45);\n   const calibrationReliability=clamp(Number(opinion.memory?.confidenceReliability??.9),.65,1.15);\n   const reliability=clamp(learnedWeight*(.85+.15*calibrationReliability),.55,1.45);
   const confidence=clamp(Number(opinion.confidence)||0,0,100)/100;
   return {opinion,reliability,weight:confidence*reliability};
  });
  const total=rows.reduce((sum,row)=>sum+row.weight,0);
  const score=total>0?rows.reduce((sum,row)=>sum+row.opinion.score*row.weight,0)/total:0;
  const confidence=total>0?rows.reduce((sum,row)=>sum+clamp(row.opinion.confidence,0,100)*row.weight,0)/total:0;
  const reliability=rows.length?rows.reduce((sum,row)=>sum+row.reliability,0)/rows.length:1;
  const effectiveWeight=FAMILY_WEIGHT[family]*(confidence/100)*reliability;
  families.push({family,analystIds:items.map(x=>x.id),score:Number(score.toFixed(2)),confidence:Math.round(confidence),reliability:Number(reliability.toFixed(3)),weight:FAMILY_WEIGHT[family],effectiveWeight:Number(effectiveWeight.toFixed(5)),direction:direction(score)});
 }
 const active=families.filter(x=>x.confidence>0&&x.effectiveWeight>0);
 const totalEffectiveWeight=active.reduce((sum,f)=>sum+f.effectiveWeight,0);
 const weightedMean=totalEffectiveWeight>0?active.reduce((sum,f)=>sum+f.score*f.effectiveWeight,0)/totalEffectiveWeight:0;
 const robustMedian=weightedMedian(active.map(f=>({score:f.score,weight:f.effectiveWeight})));
 const weightedScore=totalEffectiveWeight>0?(Math.abs(weightedMean)<25?weightedMean:robustMedian*.65+weightedMean*.35):0;
 const directionalWeight=active.reduce((sum,f)=>sum+(f.direction==='NEUTRAL'?0:f.effectiveWeight),0);
 const longWeight=active.filter(f=>f.direction==='LONG').reduce((sum,f)=>sum+f.effectiveWeight,0);
 const shortWeight=active.filter(f=>f.direction==='SHORT').reduce((sum,f)=>sum+f.effectiveWeight,0);
 const agreement=directionalWeight>0?Math.round(Math.max(longWeight,shortWeight)/directionalWeight*100):0;
 const directionalCoverage=totalEffectiveWeight>0?Math.round(directionalWeight/totalEffectiveWeight*100):0;
 const rawConfidence=totalEffectiveWeight>0?active.reduce((sum,f)=>sum+f.confidence*f.effectiveWeight,0)/totalEffectiveWeight:0;
 const familyDiversityFactor=Math.min(1,active.length/3);
 const confidence=direction(weightedScore)==='NEUTRAL'?0:Math.min(96,Math.round(rawConfidence*(.65+.35*agreement/100)*(.7+.3*familyDiversityFactor)));
 const familyConcentration=totalEffectiveWeight>0?Math.max(...active.map(f=>f.effectiveWeight))/totalEffectiveWeight:0;
 const dissent=active.filter(f=>f.direction!=='NEUTRAL'&&f.direction!==direction(weightedScore)).sort((a,b)=>b.effectiveWeight-a.effectiveWeight).map(f=>({family:f.family,direction:f.direction,score:f.score,confidence:f.confidence,analysts:f.analystIds}));
 const decisionQuality=Math.round(confidence*.45+agreement*.3+directionalCoverage*.15+(1-familyConcentration)*100*.1);
 return {
  direction:direction(weightedScore),score:Math.round(weightedScore),confidence,agreement,
  directionalCoverage,familyConcentration:Number(familyConcentration.toFixed(4)),
  decisionQuality:Math.max(0,Math.min(100,decisionQuality)),
  families:active.sort((a,b)=>b.effectiveWeight-a.effectiveWeight),dissent,activeFamilies:active.length,
 };
}
