import type { AnalystOpinion } from './analyst-brain';
import { evaluateDirectionalForecastPath, type EvaluationCandle } from './dro-cognitive-core/walk-forward-evaluator';
import { buildStrategyCompetitionReport, toStrategyTrackRecords, type StrategyOutcomeRecord, type StrategyOutcomeSplit } from './dro-cognitive-core/strategy-competition';

export type MemoryKind = 'OBSERVATION' | 'PREDICTION' | 'OUTCOME' | 'LESSON' | 'CONFLICT' | 'FACT';
export type AnalystOutcome = 'WIN' | 'LOSS' | 'INVALIDATED' | 'OPEN';
export type AnalystMemoryRecord = { id:string; analystId:string; kind:MemoryKind; timestamp:string; symbol:string; regime:string; summary:string; evidence:string[]; tags:string[]; confidence:number; outcome?:AnalystOutcome; returnPct?:number };
export type AnalystProfile = { analystId:string; observations:number; evaluatedPredictions:number; wins:number; losses:number; invalidated:number; open:number; winRate:number|null; averageReturnPct:number|null; confidenceReliability:number; brierScore?:number|null; calibrationError?:number|null; currentWeight:number; specialization:string[]; recentLessons:string[]; lastUpdated:string|null };

const MAX_RECORDS=20000, MAX_LESSONS_PER_ANALYST=80;
const records:AnalystMemoryRecord[]=[]; const weights=new Map<string,number>();
const evaluatedPredictionIds=new Set<string>();
let hydrated=false; let hydrationPromise:Promise<void>|null=null;
const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
function ensureWeight(id:string){if(!weights.has(id))weights.set(id,1);return weights.get(id)??1;}
function hashId(v:string){let h=2166136261;for(let i=0;i<v.length;i++)h=Math.imul(h^v.charCodeAt(i),16777619);return `${Date.now().toString(36)}-${(h>>>0).toString(36)}`;}

async function persist(item:AnalystMemoryRecord){try{const m=await import('./persistent-memory');await m.persistMemory(item);}catch{/* DB is optional; runtime memory remains available. */}}

export async function initializePersistentMemory(){
  if(hydrated)return;
  if(hydrationPromise)return hydrationPromise;
  hydrationPromise=(async()=>{try{const m=await import('./persistent-memory');const [loaded,profiles]=await Promise.all([m.hydrateAnalystMemory(MAX_RECORDS),m.hydrateAnalystProfiles()]);if(loaded.length)records.splice(0,records.length,...loaded.slice(-MAX_RECORDS));for(const r of records)ensureWeight(r.analystId);for(const profile of profiles){if(Number.isFinite(profile.currentWeight))weights.set(profile.analystId,clamp(profile.currentWeight,.55,1.45));}}catch{/* no database configured or temporarily unavailable */}finally{hydrated=true;}})();
  return hydrationPromise;
}

export function remember(record:Omit<AnalystMemoryRecord,'id'|'timestamp'>&{id?:string;timestamp?:string}){const item={...record,id:record.id??hashId(`${record.analystId}:${record.kind}:${record.summary}`),timestamp:record.timestamp??new Date().toISOString()};records.push(item);if(records.length>MAX_RECORDS)records.splice(0,records.length-MAX_RECORDS);void persist(item);return item;}
export function rememberAnalystOpinions(symbol:string,regime:string,opinions:AnalystOpinion[],entryPrice?:number,interval='15m',pathStartAt?:number){
  const now=Date.now();
  for(const o of opinions){
    const pathKey=Number.isSafeInteger(pathStartAt)&&Number(pathStartAt)>0?`pathStartAt:${Number(pathStartAt)}`:null;
    const recent=records.slice(-2000).some(r=>r.kind==='PREDICTION'&&r.analystId===o.id&&r.symbol===symbol&&r.evidence.includes(`interval:${interval}`)&&(pathKey?r.evidence.includes(pathKey):now-Date.parse(r.timestamp)<60_000));
    if(recent)continue;
    remember({analystId:o.id,kind:'PREDICTION',symbol,regime,summary:`${o.direction} ${o.score} / ${o.confidence}%`,evidence:[...o.evidence.slice(0,11),`interval:${interval}`,...(Number.isFinite(entryPrice)&&Number(entryPrice)>0?[`entryPrice:${Number(entryPrice)}`]:[]),...(Number.isSafeInteger(pathStartAt)&&Number(pathStartAt)>0?[`pathStartAt:${Number(pathStartAt)}`]:[])],tags:[o.direction,regime,o.independentMethod,`interval:${interval}`],confidence:o.confidence});
  }
}
export function recordAnalystOutcome(analystId:string,symbol:string,regime:string,outcome:AnalystOutcome,returnPct:number,lesson:string,predictionId?:string,interval?:string,extraEvidence:string[]=[]){remember({analystId,kind:outcome==='OPEN'?'OBSERVATION':'OUTCOME',symbol,regime,summary:`${outcome}: ${returnPct.toFixed(4)}%`,evidence:[...(lesson?[lesson]:[]),...(predictionId?[`predictionId:${predictionId}`]:[]),...extraEvidence],tags:[outcome,regime,...(interval?[`interval:${interval}`]:[])],confidence:100,outcome,returnPct});if(lesson.trim())remember({analystId,kind:'LESSON',symbol,regime,summary:lesson.trim(),evidence:predictionId?[`predictionId:${predictionId}`]:[],tags:[regime],confidence:100});adaptWeight(analystId);void persistProfile(analystId);}
function adaptWeight(id:string){const e=records.filter(r=>r.analystId===id&&r.kind==='OUTCOME'&&r.outcome!=='OPEN').slice(-120);if(e.length<20)return;const w=e.filter(r=>r.outcome==='WIN').length;const avg=e.reduce((s,r)=>s+(r.returnPct??0),0)/e.length;const sw=(w+10)/(e.length+20);const performance=clamp((sw-.5)*2+clamp(avg/5,-1,1),-1,1);const reliability=clamp(e.length/50,.35,1);const p=performance*(0.4+0.6*reliability);const previous=ensureWeight(id);const target=clamp(1+p*.45,.55,1.45);weights.set(id,Number(clamp(previous*.7+target*.3,.55,1.45).toFixed(4)));}
export function evaluateMaturedPredictions(symbol:string,interval:string,history:EvaluationCandle[],regime:string,now=Date.now()){
  const toMs=(value:string)=>{const match=value.match(/^(\d+)(s|m|h|d|w|M)$/);if(!match)return 3_600_000;const n=Number(match[1]);const unit=match[2];return n*(unit==='s'?1_000:unit==='m'?60_000:unit==='h'?3_600_000:unit==='d'?86_400_000:unit==='w'?604_800_000:2_592_000_000);};
  let evaluated=0,skipped=0,incomplete=0;
  for(const prediction of records.filter(row=>row.kind==='PREDICTION'&&row.symbol===symbol).slice(-500)){
    const linkedOutcome=records.some(row=>row.kind==='OUTCOME'&&row.evidence.includes(`predictionId:${prediction.id}`));
    if(evaluatedPredictionIds.has(prediction.id)||linkedOutcome){skipped++;evaluatedPredictionIds.add(prediction.id);continue;}
    const predictionInterval=prediction.evidence.find(x=>x.startsWith('interval:'))?.slice(9)||prediction.tags.find(x=>x.startsWith('interval:'))?.slice(9)||interval;
    const pathStart=Number(prediction.evidence.find(x=>x.startsWith('pathStartAt:'))?.slice(12));
    const direction=prediction.tags[0];
    if(!Number.isSafeInteger(pathStart)||(direction!=='LONG'&&direction!=='SHORT')){skipped++;continue;}
    const result=evaluateDirectionalForecastPath({predictionAt:pathStart,side:direction,horizonMs:toMs(predictionInterval)*8,feeBpsPerSide:5,slippageBpsPerSide:2},history,now);
    if(result.status==='INCOMPLETE'){incomplete++;continue;}
    if(result.status!=='EVALUATED'||result.netReturnPct===null){skipped++;continue;}
    const outcome=result.netReturnPct>0?'WIN':result.netReturnPct<0?'LOSS':'INVALIDATED';
    const details=[
      `grossReturnPct:${result.grossReturnPct}`,
      `netReturnPct:${result.netReturnPct}`,
      `entryPrice:${result.entryPrice}`,
      `exitPrice:${result.exitPrice}`,
      `MFE:${result.maxFavorableExcursionPct}`,
      `MAE:${result.maxAdverseExcursionPct}`,
      `avoidedLossPct:${result.noTrade?.avoidedLossPct}`,
      `missedGainPct:${result.noTrade?.missedGainPct}`,
      `evaluationMethod:closed-candle-fixed-horizon-v1`
    ];
    recordAnalystOutcome(prediction.analystId,symbol,prediction.regime||regime,outcome,result.netReturnPct,
      `Paper-evaluated ${direction} forecast after ${predictionInterval}; entry at next candle open, fixed eight-bar horizon, net of assumed 5 bps fee and 2 bps slippage per side. ${result.reason}`,
      prediction.id,predictionInterval,details);
    evaluatedPredictionIds.add(prediction.id);evaluated++;
  }
  return {evaluated,skipped,incomplete,method:'closed-candle-fixed-horizon-v1',costAssumption:{feeBpsPerSide:5,slippageBpsPerSide:2}};
}

export function getAnalystMemory(id:string,limit=24){return records.filter(r=>r.analystId===id).slice(-Math.max(1,Math.min(200,limit)));}
export function retrieveRelevantMemories(id:string,query:string,symbol?:string,regime?:string,limit=12){const tokens=String(query).toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean);const now=Date.now();return records.filter(r=>r.analystId===id).map(r=>{const hay=`${r.symbol} ${r.regime} ${r.summary} ${r.evidence.join(' ')} ${r.tags.join(' ')}`.toLowerCase();const hits=tokens.reduce((n,t)=>n+(hay.includes(t)?1:0),0);const age=Math.max(0,(now-Date.parse(r.timestamp))/86400000);const recency=Math.exp(-age/30);const context=(symbol&&r.symbol===symbol.toUpperCase()?0.8:0)+(regime&&r.regime===regime?0.8:0);return {...r,relevance:Number((hits*2+context+recency+r.confidence/1000).toFixed(4))};}).sort((a,b)=>b.relevance-a.relevance).slice(0,Math.max(1,Math.min(50,limit)));}

export function getAdaptiveAnalystWeight(id:string,regime?:string,symbol?:string,interval?:string){
  const global=ensureWeight(id);
  if(!regime)return Number(clamp(global,.65,1.35).toFixed(4));
  const all=records.filter(r=>r.analystId===id&&r.kind==='OUTCOME'&&r.outcome!=='OPEN'&&r.regime===regime).slice(-160);
  const exact=all.filter(r=>(!symbol||r.symbol===symbol.toUpperCase())&&(!interval||r.tags.includes(`interval:${interval}`))).slice(-80);
  const e=exact.length>=12?exact:all.slice(-80);
  if(e.length<12)return Number(clamp(global,.65,1.35).toFixed(4));
  const now=Date.now();
  let winMass=0, totalMass=0, returnMass=0;
  for(const r of e){
    const ageDays=Math.max(0,(now-Date.parse(r.timestamp))/86400000);
    const recency=Math.exp(-ageDays/21);
    const context=(symbol&&r.symbol===symbol.toUpperCase()?1.15:1)*(interval&&r.tags.includes(`interval:${interval}`)?1.1:1);
    const mass=recency*context;
    totalMass+=mass;
    if(r.outcome==='WIN')winMass+=mass;
    returnMass+=(r.returnPct??0)*mass;
  }
  const weightedWinRate=totalMass?winMass/totalMass:.5;
  const weightedReturn=totalMass?returnMass/totalMass:0;
  const signal=clamp((weightedWinRate-.5)*1.8+clamp(weightedReturn/6,-.45,.45),-.8,.8);
  const evidenceStrength=clamp(e.length/50,.25,1);
  const contextStrength=exact.length>=12?clamp(exact.length/30,.35,1):.35;
  const contextualTarget=clamp(1+signal*.32*evidenceStrength*(0.55+0.45*contextStrength),.72,1.28);
  return Number(clamp(global*.62+contextualTarget*.38,.65,1.35).toFixed(4));
}
export function getAnalystProfile(id:string):AnalystProfile{const mine=records.filter(r=>r.analystId===id);const outs=mine.filter(r=>r.kind==='OUTCOME'&&r.outcome);const ev=outs.filter(r=>r.outcome!=='OPEN');const wins=ev.filter(r=>r.outcome==='WIN').length;const losses=ev.filter(r=>r.outcome==='LOSS').length;const invalidated=ev.filter(r=>r.outcome==='INVALIDATED').length;const open=outs.filter(r=>r.outcome==='OPEN').length;const returns=ev.map(r=>r.returnPct??0);const winRate=ev.length?wins/ev.length:null;const averageReturnPct=returns.length?returns.reduce((a,b)=>a+b,0)/returns.length:null;const calibrated=ev.flatMap(outcome=>{const predictionId=outcome.evidence.find(x=>x.startsWith('predictionId:'))?.slice(13);const prediction=predictionId?mine.find(r=>r.kind==='PREDICTION'&&r.id===predictionId):undefined;if(!prediction)return[];const predicted=clamp(prediction.confidence/100,0,1);const actual=outcome.outcome==='WIN'?1:0;return[{predicted,actual}];});const brierScore=calibrated.length?calibrated.reduce((sum,row)=>sum+(row.predicted-row.actual)**2,0)/calibrated.length:null;const calibrationError=calibrated.length?calibrated.reduce((sum,row)=>sum+Math.abs(row.predicted-row.actual),0)/calibrated.length:null;const calibrationBase=brierScore===null ? 0.9 : clamp(1-(brierScore-.25)*.5,.75,1.15);const confidenceReliability=clamp(calibrationBase*(.85+.15*Math.min(1,calibrated.length/20)),.65,1.15);const tags=new Map<string,number>();for(const r of mine.slice(-500))for(const tag of r.tags)tags.set(tag,(tags.get(tag)??0)+1);const specialization=[...tags.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([tag])=>tag);const lessons=mine.filter(r=>r.kind==='LESSON').slice(-MAX_LESSONS_PER_ANALYST);return{analystId:id,observations:mine.length,evaluatedPredictions:ev.length,wins,losses,invalidated,open,winRate,averageReturnPct,confidenceReliability,brierScore,calibrationError,currentWeight:ensureWeight(id),specialization,recentLessons:lessons.slice(-8).map(r=>r.summary),lastUpdated:mine.at(-1)?.timestamp??null};}
async function persistProfile(id:string){try{const m=await import('./persistent-memory');await m.persistProfile(getAnalystProfile(id));}catch{/* optional persistence */}}
export function getAllAnalystProfiles(ids:string[]){return ids.map(getAnalystProfile);}
export function buildMemoryContext(id:string,query='',symbol?:string,regime?:string,interval?:string){return{profile:getAnalystProfile(id),memories:query?retrieveRelevantMemories(id,query,symbol,regime,12):getAnalystMemory(id,12),effectiveWeight:getAdaptiveAnalystWeight(id,regime,symbol,interval)};}

/**
 * Records a strategy-tagged, already-matured paper/backtest outcome.
 * The caller must assign the split from a predeclared chronological dataset partition;
 * this function deliberately does not infer TRAIN/VALIDATION/TEST from the result.
 */
export function recordStrategyOutcome(input:{
  strategyId:string;symbol:string;regime:string;interval:string;split:StrategyOutcomeSplit;
  netReturnPct:number;sourceId:string;timestamp?:number;maturedAt?:number;tradeId?:string;
}){
  const at=input.timestamp??Date.now();
  const maturedAt=input.maturedAt??at;
  if(!input.strategyId.trim()||!input.symbol.trim()||!input.regime.trim()||!input.interval.trim()||
     !input.sourceId.trim()||!Number.isSafeInteger(at)||at<0||!Number.isSafeInteger(maturedAt)||maturedAt<at||
     !Number.isFinite(input.netReturnPct)||input.netReturnPct<=-100||Math.abs(input.netReturnPct)>50||
     (input.tradeId!==undefined&&(!input.tradeId.trim()||input.tradeId.length>512)))return null;
  const tradeTag=input.tradeId ? 'tournamentTradeId:'+input.tradeId : null;
  if(tradeTag&&records.some(r=>r.kind==='OUTCOME'&&r.evidence.includes(tradeTag)))return null;
  return remember({id:input.tradeId?`strategy-outcome:${input.tradeId}`:undefined,analystId:'strategy:'+input.strategyId,kind:'OUTCOME',symbol:input.symbol.toUpperCase(),regime:input.regime,
    summary:'STRATEGY '+input.strategyId+' '+input.split+': '+input.netReturnPct.toFixed(5)+'% net ['+input.sourceId+']'+(input.tradeId?' trade:'+input.tradeId:''),
    evidence:['strategyId:'+input.strategyId,'split:'+input.split,'interval:'+input.interval,
      'sourceId:'+input.sourceId,'sourceTimestamp:'+at,'maturedAt:'+maturedAt,...(tradeTag?[tradeTag]:[])],
    tags:['strategy:'+input.strategyId,'split:'+input.split,'interval:'+input.interval,input.regime],
    confidence:100,outcome:input.netReturnPct>0?'WIN':input.netReturnPct<0?'LOSS':'INVALIDATED',returnPct:input.netReturnPct});
}

/** Idempotently ingests the matured outcomes of one historical tournament run. */
export async function recordStrategyTournamentOutcomes(outcomes:StrategyOutcomeRecord[],sourceId:string){
  if(!sourceId.trim())return {recorded:0,duplicates:0,rejected:outcomes.length,persisted:0,runtimeOnly:0};
  await initializePersistentMemory();
  let recorded=0,duplicates=0,rejected=0,persisted=0;
  const persistence=await import('./persistent-memory');
  for(const outcome of outcomes){
    const row=recordStrategyOutcome({...outcome,sourceId,tradeId:outcome.id,timestamp:outcome.timestamp,maturedAt:outcome.maturedAt});
    if(row){
      recorded++;
      if(await persistence.persistMemory(row))persisted++;
    }else if(records.some(r=>r.kind==='OUTCOME'&&r.evidence.includes('tournamentTradeId:'+outcome.id)))duplicates++;
    else rejected++;
  }
  return {recorded,duplicates,rejected,persisted,runtimeOnly:recorded-persisted};
}
/** Reads only explicitly tagged strategy outcomes; untagged analyst opinions are never treated as strategy fills. */
export function getStrategyTrackRecords(symbol?:string,interval?:string,regime?:string){
  const outcomes=records.filter(r=>r.kind==='OUTCOME'&&r.analystId.startsWith('strategy:')&&r.returnPct!==undefined)
    .flatMap(r=>{
      const strategyId=r.evidence.find(x=>x.startsWith('strategyId:'))?.slice(11);
      const split=r.evidence.find(x=>x.startsWith('split:'))?.slice(6) as StrategyOutcomeSplit|undefined;
      const recordInterval=r.evidence.find(x=>x.startsWith('interval:'))?.slice(9);
      const timestamp=Number(r.evidence.find(x=>x.startsWith('sourceTimestamp:'))?.slice(16)??Date.parse(r.timestamp));
      const maturedAt=Number(r.evidence.find(x=>x.startsWith('maturedAt:'))?.slice(10)??timestamp);
      if(!strategyId||!recordInterval||!split||!['TRAIN','VALIDATION','TEST'].includes(split)||!Number.isSafeInteger(timestamp)||!Number.isSafeInteger(maturedAt)||maturedAt<timestamp)return[];
      return[{id:r.evidence.find(x=>x.startsWith('tournamentTradeId:'))?.slice(18)??r.id,strategyId,symbol:r.symbol,interval:recordInterval,regime:r.regime,timestamp,maturedAt,split,netReturnPct:Number(r.returnPct)}];
    })
    .filter(r=>(!symbol||r.symbol===symbol.toUpperCase())&&(!interval||r.interval===interval)&&(!regime||r.regime===regime));
  const report=buildStrategyCompetitionReport({outcomes});
  return toStrategyTrackRecords(report);
}
