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

export function getEvidenceFamily(analystId:string):EvidenceFamily|null {
 return FAMILY_BY_ANALYST[analystId]??null;
}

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
   const reliability=clamp(Number(opinion.memory?.currentWeight??1),.55,1.45);
   const confidence=clamp(Number(opinion.confidence)||0,0,100)/100;
   return {opinion,reliability,weight:confidence*reliability};
  });
  const total=rows.reduce((sum,row)=>sum+row.weight,0);
  const score=total>0?rows.reduce((sum,row)=>sum+row.opinion.score*row.weight,0)/total:0;
  const confidence=total>0?rows.reduce((sum,row)=>sum+clamp(row.opinion.confidence,0,100)*row.weight,0)/total:0;
  const reliability=rows.length?rows.reduce((sum,row)=>sum+row.reliability,0)/rows.length:1;
  families.push({family,analystIds:items.map(x=>x.id),score:Number(score.toFixed(2)),confidence:Math.round(confidence),reliability:Number(reliability.toFixed(3)),weight:FAMILY_WEIGHT[family],direction:direction(score)});
 }
 const active=families.filter(x=>x.confidence>0);
 const totalWeight=active.reduce((sum,f)=>sum+f.weight,0);
 const weightedScore=totalWeight>0?active.reduce((sum,f)=>sum+f.score*(f.confidence/100)*f.weight*f.reliability,0)/active.reduce((sum,f)=>sum+(f.confidence/100)*f.weight*f.reliability,0):0;
 const directionalWeight=active.reduce((sum,f)=>sum+(f.direction==='NEUTRAL'?0:f.weight*(f.confidence/100)*f.reliability),0);
 const longWeight=active.filter(f=>f.direction==='LONG').reduce((sum,f)=>sum+f.weight*(f.confidence/100)*f.reliability,0);
 const shortWeight=active.filter(f=>f.direction==='SHORT').reduce((sum,f)=>sum+f.weight*(f.confidence/100)*f.reliability,0);
 const agreement=directionalWeight>0?Math.round(Math.max(longWeight,shortWeight)/directionalWeight*100):0;
 const confidence=active.length?Math.round(active.reduce((sum,f)=>sum+f.confidence*f.weight,0)/Math.max(totalWeight,1e-9)):0;
 const dissent=[...active].filter(f=>f.direction!=='NEUTRAL'&&f.direction!==direction(weightedScore)).sort((a,b)=>b.confidence-a.confidence).map(f=>({family:f.family,direction:f.direction,score:f.score,confidence:f.confidence,analysts:f.analystIds}));
 return {direction:direction(weightedScore),score:Math.round(weightedScore),confidence:Math.min(96,confidence),agreement,families:active.sort((a,b)=>b.weight-a.weight),dissent,activeFamilies:active.length};
}
