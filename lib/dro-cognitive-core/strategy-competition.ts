/**
 * Offline strategy competition and performance ledger.
 * Validation outcomes may rank strategies; holdout TEST outcomes are reporting-only.
 * No orders, market-data fabrication, or probability claims are made here.
 */
export type StrategyOutcomeSplit = 'TRAIN' | 'VALIDATION' | 'TEST';
export type StrategyOutcomeRecord = {
  id: string;
  strategyId: string;
  symbol: string;
  interval: string;
  regime: string;
  timestamp: number;
  maturedAt: number;
  split: StrategyOutcomeSplit;
  netReturnPct: number;
};
export type StrategyPerformanceMetrics = {
  samples: number;
  wins: number;
  losses: number;
  flats: number;
  winRatePct: number | null;
  expectancyPct: number | null;
  profitFactor: number | null;
  maxDrawdownPct: number | null;
  averageWinPct: number | null;
  averageLossPct: number | null;
  standardErrorPct: number | null;
  expectancyLowerBoundPct: number | null;
};
export type StrategyCompetitionRow = {
  strategyId: string;
  symbol: string;
  interval: string;
  regime: string;
  validation: StrategyPerformanceMetrics;
  test: StrategyPerformanceMetrics;
  selectionScore: number | null;
  eligibility: 'ELIGIBLE' | 'INSUFFICIENT_VALIDATION' | 'INVALID';
  reasons: string[];
};
export type StrategyCompetitionReport = {
  version: 'dro-strategy-competition-v1';
  generatedAt: number;
  rows: StrategyCompetitionRow[];
  policy: {
    selectionUses: 'VALIDATION_ONLY';
    testSetIsReportingOnly: true;
    minimumValidationSamples: number;
    maximumHistoryInfluence: number;
    returnOutlierLimitPct: number;
  };
};
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
const finite=(v:number)=>Number.isFinite(v);
const emptyMetrics=():StrategyPerformanceMetrics=>({samples:0,wins:0,losses:0,flats:0,winRatePct:null,expectancyPct:null,profitFactor:null,maxDrawdownPct:null,averageWinPct:null,averageLossPct:null,standardErrorPct:null,expectancyLowerBoundPct:null});
function metrics(records:StrategyOutcomeRecord[]):StrategyPerformanceMetrics{
 if(!records.length)return emptyMetrics();
 const returns=records.map(x=>x.netReturnPct);
 const wins=returns.filter(x=>x>0),losses=returns.filter(x=>x<0),flats=returns.filter(x=>x===0);
 const mean=returns.reduce((a,b)=>a+b,0)/returns.length;
 const variance=returns.length>1?returns.reduce((a,b)=>a+(b-mean)**2,0)/(returns.length-1):0;
 const standardError=returns.length>1?Math.sqrt(variance/returns.length):null;
 let equity=1,peak=1,maxDd=0;
 for(const r of returns){equity*=1+r/100;peak=Math.max(peak,equity);if(peak>0)maxDd=Math.max(maxDd,(peak-equity)/peak*100);}
 const grossWin=wins.reduce((a,b)=>a+b,0),grossLoss=Math.abs(losses.reduce((a,b)=>a+b,0));
 return {
  samples:returns.length,wins:wins.length,losses:losses.length,flats:flats.length,
  winRatePct:Number((wins.length/returns.length*100).toFixed(4)),
  expectancyPct:Number(mean.toFixed(6)),
  profitFactor:grossLoss===0?(grossWin>0?null:0):Number((grossWin/grossLoss).toFixed(5)),
  maxDrawdownPct:Number(maxDd.toFixed(5)),
  averageWinPct:wins.length?Number((grossWin/wins.length).toFixed(6)):null,
  averageLossPct:losses.length?Number((losses.reduce((a,b)=>a+b,0)/losses.length).toFixed(6)):null,
  standardErrorPct:standardError===null?null:Number(standardError.toFixed(6)),
  expectancyLowerBoundPct:standardError===null?null:Number((mean-1.96*standardError).toFixed(6)),
 };
}
function validRecord(r:StrategyOutcomeRecord,now:number,limit:number):boolean{
 return Boolean(r.id&&r.strategyId&&r.symbol&&r.interval&&r.regime&&
  Number.isSafeInteger(r.timestamp)&&r.timestamp>=0&&Number.isSafeInteger(r.maturedAt)&&
  r.maturedAt>=r.timestamp&&r.maturedAt<=now&&finite(r.netReturnPct)&&
  r.netReturnPct>-100&&Math.abs(r.netReturnPct)<=limit&&
  (r.split==='TRAIN'||r.split==='VALIDATION'||r.split==='TEST'));
}
export function buildStrategyCompetitionReport(input:{
 outcomes:StrategyOutcomeRecord[];
 now?:number;
 minimumValidationSamples?:number;
 returnOutlierLimitPct?:number;
}):StrategyCompetitionReport{
 const now=input.now??Date.now();
 const minSamples=Math.max(2,Math.floor(input.minimumValidationSamples??30));
 const outlierLimit=Math.max(1,Math.min(1000,input.returnOutlierLimitPct??50));
 const seen=new Set<string>();
 const valid:StrategyOutcomeRecord[]=[];
 const invalidByKey=new Map<string,string[]>();
 for(const r of input.outcomes){
  const key=[r.strategyId,r.symbol.toUpperCase(),r.interval,r.regime].join('|');
  const reasons=invalidByKey.get(key)??[];
  if(!validRecord(r,now,outlierLimit)){reasons.push('Malformed, immature, future-dated or outlier outcome excluded.');invalidByKey.set(key,reasons);continue;}
  if(seen.has(r.id)){reasons.push('Duplicate outcome ID excluded.');invalidByKey.set(key,reasons);continue;}
  seen.add(r.id);
  valid.push({...r,symbol:r.symbol.toUpperCase()});
 }
 const groups=new Map<string,StrategyOutcomeRecord[]>();
 for(const r of valid){const key=[r.strategyId,r.symbol,r.interval,r.regime].join('|');groups.set(key,[...(groups.get(key)??[]),r]);}
 for(const [key,reasons] of invalidByKey){if(!groups.has(key))groups.set(key,[]);}
 const rows:StrategyCompetitionRow[]=[];
 for(const [key,group] of groups){
  const [strategyId,symbol,interval,regime]=key.split('|');
  const ordered=[...group].sort((a,b)=>a.timestamp-b.timestamp||a.id.localeCompare(b.id));
  const validation=metrics(ordered.filter(x=>x.split==='VALIDATION'));
  const test=metrics(ordered.filter(x=>x.split==='TEST'));
  const reasons=[...(invalidByKey.get(key)??[])];
  if(validation.samples<minSamples)reasons.push('Insufficient matured validation outcomes; neutral prior required.');
  const eligible=validation.samples>=minSamples;
  // Lower confidence bound reduces small-sample and unstable-edge overfitting.
  const lcb=validation.expectancyLowerBoundPct??0;
  const ddPenalty=(validation.maxDrawdownPct??0)*.18;
  const pfBonus=validation.profitFactor===null?0:clamp((validation.profitFactor-1)*.35,-1.5,1.5);
  const shrinkage=Math.min(.4,validation.samples/(validation.samples+30));
  const score=eligible?Number(clamp((lcb+pfBonus-ddPenalty)*shrinkage,-5,5).toFixed(5)):null;
  rows.push({strategyId,symbol,interval,regime,validation,test,selectionScore:score,eligibility:eligible?'ELIGIBLE':'INSUFFICIENT_VALIDATION',reasons});
 }
 rows.sort((a,b)=>(b.selectionScore??-Infinity)-(a.selectionScore??-Infinity)||a.strategyId.localeCompare(b.strategyId));
 return {version:'dro-strategy-competition-v1',generatedAt:now,rows,policy:{selectionUses:'VALIDATION_ONLY',testSetIsReportingOnly:true,minimumValidationSamples:minSamples,maximumHistoryInfluence:.4,returnOutlierLimitPct:outlierLimit}};
}

/** Adapter for the router: only validation metrics are exposed to selection. */
export function toStrategyTrackRecords(report:StrategyCompetitionReport){
 return report.rows.filter(row=>row.eligibility==='ELIGIBLE').map(row=>({
  strategyId:row.strategyId,regime:row.regime,symbol:row.symbol,interval:row.interval,
  samples:row.validation.samples,
  validationExpectancyPct:row.validation.expectancyLowerBoundPct,
  validationProfitFactor:row.validation.profitFactor,
  validationMaxDrawdownPct:row.validation.maxDrawdownPct,
  testSetUsedForSelection:false as const,
 }));
}
