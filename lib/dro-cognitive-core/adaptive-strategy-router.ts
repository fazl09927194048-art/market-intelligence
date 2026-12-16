import { DRO_STRATEGY_LIBRARY, DRO_STRATEGY_LIBRARY_SIZE } from './strategy-library';
/**
 * Context-aware strategy router. Selection is advisory and paper-only:
 * it never places orders, invents missing evidence, or treats a fit score as win probability.
 */
export type StrategyDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type StrategyRegime = 'TREND_UP' | 'TREND_DOWN' | 'SIDEWAYS' | 'HIGH_VOLATILITY' | 'UNKNOWN' | string;
export type StrategyContext = {
  regime: StrategyRegime;
  trend: 'UP' | 'DOWN' | 'SIDEWAYS' | 'UNKNOWN';
  rsi: number | null;
  volatilityHigh: boolean;
  volumeExpansion: boolean | null;
  priceOutsideBand: 'UPPER' | 'LOWER' | 'INSIDE' | 'UNKNOWN';
  orderBookAvailable: boolean;
  orderBookImbalance: number | null;
  tradesAvailable: boolean;
  fundingAvailable: boolean;
  fundingRate: number | null;
  openInterestChangeAvailable: boolean;
  openInterestChangePct?: number | null;
  liquidationFeedAvailable: boolean;
  newsAvailable: boolean;
  breakingNews: boolean;
  multiTimeframeConflict: boolean;
  scenarioDirection: StrategyDirection;
  riskScore: number;
};
export type StrategyTrackRecord = {
  strategyId: string;
  regime: string;
  symbol: string;
  interval: string;
  samples: number;
  validationExpectancyPct: number | null;
  validationProfitFactor: number | null;
  validationMaxDrawdownPct: number | null;
  testSetUsedForSelection?: boolean;
};
export type StrategyCandidate = {
  id: string;
  name: string;
  family: string;
  correlationGroup: string;
  direction: StrategyDirection;
  fitScore: number;
  readiness: 'READY' | 'BLOCKED';
  requiredEvidence: string[];
  missingEvidence: string[];
  reasons: string[];
  historicalEvidence: { samples: number; expectancyPct: number | null; profitFactor: number | null; maxDrawdownPct: number | null; shrinkage: number };
  selectionScore: number;
};
export type StrategySelection = {
  version: 'dro-adaptive-strategy-router-v1';
  status: 'SELECTED' | 'NO_STRATEGY' | 'NO_TRADE';
  selected: StrategyCandidate | null;
  candidates: StrategyCandidate[];
  independentCandidates: StrategyCandidate[];
  correlatedAlternatives: { strategyId: string; correlatedWith: string }[];
  marketContext: { regime: string; trend: string; volatilityHigh: boolean; riskScore: number; multiTimeframeConflict: boolean };
  abstentionReasons: string[];
  policy: { minimumFitScore: number; minimumSamplesForHistory: number; maxHistoryWeight: number; opposingStrategyConflictMargin: number; testSetMayInfluenceSelection: false; correlationAdjustedSelection: true };
  strategyLibrary: { version: 'dro-strategy-library-v1'; totalBlueprints: number; archetypes: number; supportedArchetypes: number; researchOnlyArchetypes: number; variantSelection: 'PENDING_VARIANT_BACKTEST' };
};
type Definition = {
  id: string; name: string; family: string;
  requires: Array<keyof StrategyContext>;
  direction: (c: StrategyContext) => StrategyDirection;
  fit: (c: StrategyContext) => number;
  why: (c: StrategyContext) => string[];
};
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
function isEligibleHistoryRecord(h: StrategyTrackRecord, strategyId: string, context: StrategyContext, symbol: string, interval: string): boolean {
  return h.strategyId === strategyId &&
    h.regime === context.regime &&
    h.symbol === symbol &&
    h.interval === interval &&
    h.testSetUsedForSelection !== true &&
    Number.isSafeInteger(h.samples) && h.samples >= 1 &&
    typeof h.validationExpectancyPct === 'number' && Number.isFinite(h.validationExpectancyPct) && h.validationExpectancyPct > -100 &&
    typeof h.validationProfitFactor === 'number' && Number.isFinite(h.validationProfitFactor) && h.validationProfitFactor >= 0 &&
    typeof h.validationMaxDrawdownPct === 'number' && Number.isFinite(h.validationMaxDrawdownPct) &&
    h.validationMaxDrawdownPct >= 0 && h.validationMaxDrawdownPct <= 100;
}
const defs:Definition[]=[
 {id:'trend-following',name:'Trend Following',family:'trend',requires:['trend'],direction:c=>c.trend==='UP'?'LONG':c.trend==='DOWN'?'SHORT':'NEUTRAL',fit:c=>c.trend==='UP'||c.trend==='DOWN'?82:18,why:c=>[c.trend==='UP'||c.trend==='DOWN'?'Directional structure is established.':'No directional trend is established.']},
 {id:'momentum-continuation',name:'Momentum Continuation',family:'momentum',requires:['rsi','trend'],direction:c=>c.rsi!==null&&c.rsi>=55&&c.rsi<78&&c.trend!=='DOWN'?'LONG':c.rsi!==null&&c.rsi<=45&&c.rsi>22&&c.trend!=='UP'?'SHORT':'NEUTRAL',fit:c=>c.rsi===null?0:c.rsi>=55&&c.rsi<78&&c.trend!=='DOWN'||c.rsi<=45&&c.rsi>22&&c.trend!=='UP'?78:25,why:c=>[c.rsi===null?'RSI unavailable.':`RSI context: ${c.rsi.toFixed(1)}.`] },
 {id:'mean-reversion',name:'Mean Reversion',family:'reversion',requires:['rsi'],direction:c=>c.rsi!==null&&c.rsi<=28?'LONG':c.rsi!==null&&c.rsi>=72?'SHORT':'NEUTRAL',fit:c=>c.rsi===null?0:c.rsi<=28||c.rsi>=72?80:22,why:c=>[c.rsi===null?'RSI unavailable.':'Requires an extreme oscillator reading and rejection confirmation before execution.']},
 {id:'volatility-breakout',name:'Volatility Breakout',family:'breakout',requires:['volumeExpansion','priceOutsideBand'],direction:c=>c.volumeExpansion&&c.priceOutsideBand==='UPPER'?'LONG':c.volumeExpansion&&c.priceOutsideBand==='LOWER'?'SHORT':'NEUTRAL',fit:c=>c.volumeExpansion&&c.priceOutsideBand!=='INSIDE'&&c.priceOutsideBand!=='UNKNOWN'?86:c.volatilityHigh?48:15,why:c=>['Requires a confirmed range escape plus expanding volume.']},
 {id:'liquidity-imbalance',name:'Liquidity Imbalance',family:'microstructure',requires:['orderBookAvailable','orderBookImbalance'],direction:c=>c.orderBookImbalance!==null&&c.orderBookImbalance>.18?'LONG':c.orderBookImbalance!==null&&c.orderBookImbalance<-.18?'SHORT':'NEUTRAL',fit:c=>!c.orderBookAvailable||c.orderBookImbalance===null?0:Math.abs(c.orderBookImbalance)>.18?76:30,why:c=>['Order-book pressure is a short-lived input; spread/depth and persistence must be checked at execution.']},
 {id:'orderflow-confirmation',name:'Order Flow Confirmation',family:'orderflow',requires:['tradesAvailable','orderBookAvailable'],direction:c=>c.orderBookImbalance!==null&&c.orderBookImbalance>.12?'LONG':c.orderBookImbalance!==null&&c.orderBookImbalance<-.12?'SHORT':'NEUTRAL',fit:c=>c.tradesAvailable&&c.orderBookAvailable?72:0,why:c=>['Requires synchronized trades and order-book evidence.']},
 {id:'funding-contrarian',name:'Funding Contrarian',family:'derivatives',requires:['fundingAvailable','fundingRate'],direction:c=>c.fundingRate!==null&&c.fundingRate>.0008?'SHORT':c.fundingRate!==null&&c.fundingRate<-.0008?'LONG':'NEUTRAL',fit:c=>!c.fundingAvailable||c.fundingRate===null?0:Math.abs(c.fundingRate)>.0008?72:32,why:c=>['Funding is a crowding filter, not a standalone entry trigger.']},
 {id:'open-interest-breakout',name:'Open Interest Expansion',family:'derivatives',requires:['openInterestChangeAvailable','openInterestChangePct','tradesAvailable'],direction:c=>c.openInterestChangePct!==null&&c.openInterestChangePct!==undefined&&c.openInterestChangePct>0.05?c.scenarioDirection:'NEUTRAL',fit:c=>c.openInterestChangeAvailable&&c.openInterestChangePct!==null&&c.openInterestChangePct!==undefined&&c.openInterestChangePct>0.05&&c.tradesAvailable?78:0,why:c=>[c.openInterestChangePct===null||c.openInterestChangePct===undefined?'Requires a fresh archived OI change series.':`Archived OI change: ${c.openInterestChangePct.toFixed(3)}%; expansion threshold is +0.05%.`,'Requires trade-flow confirmation.']},
 {id:'liquidation-reversal',name:'Liquidation Reversal',family:'liquidations',requires:['liquidationFeedAvailable','tradesAvailable'],direction:c=>c.scenarioDirection==='LONG'?'SHORT':c.scenarioDirection==='SHORT'?'LONG':'NEUTRAL',fit:c=>c.liquidationFeedAvailable&&c.tradesAvailable?70:0,why:c=>['Requires a live liquidation stream and post-sweep price confirmation.']},
 {id:'multi-timeframe-confluence',name:'Multi-Timeframe Confluence',family:'multi-timeframe',requires:['trend'],direction:c=>c.multiTimeframeConflict?'NEUTRAL':c.scenarioDirection,fit:c=>c.multiTimeframeConflict?12:c.scenarioDirection!=='NEUTRAL'?76:42,why:c=>[c.multiTimeframeConflict?'Timeframes conflict; strategy is blocked.':'Requires agreement across independent timeframes.']},
 {id:'news-event-filter',name:'News/Event Reaction',family:'event',requires:['newsAvailable'],direction:c=>c.breakingNews?'NEUTRAL':c.scenarioDirection,fit:c=>!c.newsAvailable?0:c.breakingNews?10:55,why:c=>[c.breakingNews?'Breaking event: wait for volatility and spread normalization.':'News is contextual; it does not create a trade direction alone.']},
 {id:'range-fade',name:'Range Fade',family:'range',requires:['trend','rsi'],direction:c=>c.trend==='SIDEWAYS'&&c.rsi!==null&&c.rsi<35?'LONG':c.trend==='SIDEWAYS'&&c.rsi!==null&&c.rsi>65?'SHORT':'NEUTRAL',fit:c=>c.trend==='SIDEWAYS'&&c.rsi!==null?72:15,why:c=>['Requires a confirmed range boundary and rejection; avoid during expansion.']},
];
const correlationGroupFor=(family:string):string=>({
 trend:'price-momentum',momentum:'price-momentum',
 reversion:'oscillator-range',range:'oscillator-range',
 microstructure:'order-flow',orderflow:'order-flow',
 derivatives:'derivatives-positioning',
 breakout:'volatility-breakout',liquidations:'liquidation-flow',
 'multi-timeframe':'multi-timeframe-confluence',event:'event-context',
}[family]??family);
const evidenceName:Record<keyof StrategyContext,string>={regime:'market regime',trend:'price trend',rsi:'RSI',volatilityHigh:'volatility state',volumeExpansion:'volume expansion',priceOutsideBand:'Bollinger/range position',orderBookAvailable:'order book',orderBookImbalance:'order-book imbalance',tradesAvailable:'trade flow',fundingAvailable:'funding rate',fundingRate:'funding rate value',openInterestChangeAvailable:'open-interest change series',openInterestChangePct:'open-interest change percentage',liquidationFeedAvailable:'liquidation stream',newsAvailable:'news feed',breakingNews:'event status',multiTimeframeConflict:'multi-timeframe alignment',scenarioDirection:'scenario direction',riskScore:'risk score'};
export function selectAdaptiveStrategy(input:{context:StrategyContext;symbol:string;interval:string;history?:StrategyTrackRecord[];minimumFitScore?:number}):StrategySelection{
 const c=input.context, minimumFitScore=clamp(Number.isFinite(input.minimumFitScore)?(input.minimumFitScore as number):55,0,100);
 const invalidContext:string[]=[];
 if(typeof c.riskScore!=='number'||!Number.isFinite(c.riskScore)||c.riskScore<0||c.riskScore>100)invalidContext.push('risk score must be finite and within 0..100');
 if(c.rsi!==null&&(typeof c.rsi!=='number'||!Number.isFinite(c.rsi)||c.rsi<0||c.rsi>100))invalidContext.push('RSI must be null or finite and within 0..100');
 if(c.orderBookImbalance!==null&&(typeof c.orderBookImbalance!=='number'||!Number.isFinite(c.orderBookImbalance)||c.orderBookImbalance < -1||c.orderBookImbalance>1))invalidContext.push('order-book imbalance must be null or finite and within -1..1');
 if(c.fundingRate!==null&&(typeof c.fundingRate!=='number'||!Number.isFinite(c.fundingRate)))invalidContext.push('funding rate must be null or finite');
 if(c.openInterestChangePct!==null&&c.openInterestChangePct!==undefined&&(typeof c.openInterestChangePct!=='number'||!Number.isFinite(c.openInterestChangePct)||c.openInterestChangePct<=-100))invalidContext.push('open-interest change must be null or a finite percentage greater than -100');
 for(const key of ['volatilityHigh','orderBookAvailable','tradesAvailable','fundingAvailable','openInterestChangeAvailable','liquidationFeedAvailable','newsAvailable','breakingNews','multiTimeframeConflict'] as const)if(typeof c[key]!=='boolean')invalidContext.push(key+' must be boolean');
 if(!['UP','DOWN','SIDEWAYS','UNKNOWN'].includes(c.trend))invalidContext.push('trend value is invalid');
 if(!['LONG','SHORT','NEUTRAL'].includes(c.scenarioDirection))invalidContext.push('scenario direction is invalid');
 if(!String(input.symbol||'').trim()||!String(input.interval||'').trim())invalidContext.push('symbol and interval are required');
 if(invalidContext.length){
  const invalidRisk=invalidContext.some(x=>x.startsWith('risk score'));
  return {version:'dro-adaptive-strategy-router-v1',status:'NO_TRADE',selected:null,candidates:[],independentCandidates:[],correlatedAlternatives:[],marketContext:{regime:String(c.regime??'UNKNOWN'),trend:String(c.trend??'UNKNOWN'),volatilityHigh:c.volatilityHigh===true,riskScore:invalidRisk?100:clamp(Number.isFinite(c.riskScore)?c.riskScore:100,0,100),multiTimeframeConflict:true},abstentionReasons:['Invalid strategy context; ranking is disabled: '+invalidContext.join('; ')+'.'],policy:{minimumFitScore,minimumSamplesForHistory:30,maxHistoryWeight:.4,opposingStrategyConflictMargin:8,testSetMayInfluenceSelection:false,correlationAdjustedSelection:true},strategyLibrary:{version:'dro-strategy-library-v1',totalBlueprints:DRO_STRATEGY_LIBRARY_SIZE,archetypes:new Set(DRO_STRATEGY_LIBRARY.map(x=>x.family)).size,supportedArchetypes:new Set(DRO_STRATEGY_LIBRARY.filter(x=>x.executionStatus==='SUPPORTED_FAMILY').map(x=>x.family)).size,researchOnlyArchetypes:new Set(DRO_STRATEGY_LIBRARY.filter(x=>x.executionStatus==='RESEARCH_ONLY').map(x=>x.family)).size,variantSelection:'PENDING_VARIANT_BACKTEST'}};
 }
 const candidates:StrategyCandidate[]=defs.map(d=>{
  const missingEvidence=d.requires.filter(k=>{const v=c[k];return v===null||v===undefined||v===false||v==='UNKNOWN'||v==='INSIDE'&&k==='priceOutsideBand'||typeof v==='number'&&!Number.isFinite(v);}).map(k=>evidenceName[k]);
  const ready=missingEvidence.length===0;
  const fit=clamp(d.fit(c),0,100);
  const history=(Array.isArray(input.history)?input.history:[]).filter(h=>h&&isEligibleHistoryRecord(h,d.id,c,input.symbol.toUpperCase(),input.interval)).sort((a,b)=>b.samples-a.samples)[0];
  const samples=Math.max(0,Math.floor(history?.samples??0));
  const shrinkage=Math.min(0.4,samples/(samples+30));
  const expectancy=Number.isFinite(history?.validationExpectancyPct)?Number(history?.validationExpectancyPct):null;
  const pf=Number.isFinite(history?.validationProfitFactor)?Number(history?.validationProfitFactor):null;
  const dd=Number.isFinite(history?.validationMaxDrawdownPct)?Number(history?.validationMaxDrawdownPct):null;
  const histSignal=expectancy===null?0:clamp(expectancy*8,-20,20)+(pf===null?0:clamp((pf-1)*8,-8,8))-(dd===null?0:clamp(dd*.25,0,10));
  const historyAdjustment=histSignal*shrinkage;
  const regimeFit=d.fit(c);
  const riskPenalty=clamp(c.riskScore,0,100)*.22;
  const conflictPenalty=c.multiTimeframeConflict?18:0;
  const eventPenalty=c.breakingNews?22:0;
  const selectionScore=clamp(regimeFit+historyAdjustment-riskPenalty-conflictPenalty-eventPenalty,0,100);
  const direction=ready?d.direction(c):'NEUTRAL';
  const reasons=[...d.why(c),...(samples?[`Validation evidence: ${samples} matured samples; shrinkage ${shrinkage.toFixed(2)}.`]:['No eligible regime-matched validation history; neutral prior retained.']),...(missingEvidence.length?['Missing: '+missingEvidence.join(', ')+'.']:[])];
  return {id:d.id,name:d.name,family:d.family,correlationGroup:correlationGroupFor(d.family),direction,fitScore:Math.round(fit),readiness:(ready?'READY':'BLOCKED') as 'READY'|'BLOCKED',requiredEvidence:d.requires.map(k=>evidenceName[k]),missingEvidence,reasons,historicalEvidence:{samples,expectancyPct:expectancy,profitFactor:pf,maxDrawdownPct:dd,shrinkage:Number(shrinkage.toFixed(3))},selectionScore:Number(selectionScore.toFixed(2))};
 }).sort((a,b)=>b.selectionScore-a.selectionScore);
 const eligible=candidates.filter(x=>x.readiness==='READY'&&x.fitScore>=minimumFitScore&&x.direction!=='NEUTRAL').sort((a,b)=>b.selectionScore-a.selectionScore);
 const abstentionReasons:string[]=[];
 if(!eligible.length)abstentionReasons.push('No strategy has both sufficient context fit and all required evidence.');
 if(c.riskScore>=80)abstentionReasons.push('Risk score is critically high.');
 if(c.breakingNews)abstentionReasons.push('Breaking news blocks new strategy selection until conditions stabilize.');
 if(c.multiTimeframeConflict)abstentionReasons.push('Multi-timeframe conflict blocks directional strategy selection.');
 const independentCandidates:StrategyCandidate[]=[];
 const correlatedAlternatives:{strategyId:string;correlatedWith:string}[]=[];
 const bestByCorrelationGroup=new Map<string,StrategyCandidate>();
 for(const candidate of eligible){
  const existing=bestByCorrelationGroup.get(candidate.correlationGroup);
  if(!existing){bestByCorrelationGroup.set(candidate.correlationGroup,candidate);independentCandidates.push(candidate);}
  else correlatedAlternatives.push({strategyId:candidate.id,correlatedWith:existing.id});
 }
 const selected=independentCandidates[0]??null;
 const opposing=selected?independentCandidates.find(candidate=>candidate.direction!==selected.direction&&candidate.selectionScore>=selected.selectionScore-8):undefined;
 if(opposing)abstentionReasons.push('Competing evidence-ready strategies disagree: '+selected!.name+' '+selected!.direction+' ('+selected!.selectionScore+') vs '+opposing.name+' '+opposing.direction+' ('+opposing.selectionScore+'); score gap is within the 8-point conflict margin.');
 const blocked=abstentionReasons.length>0;
 return {version:'dro-adaptive-strategy-router-v1',status:blocked?'NO_TRADE':selected?'SELECTED':'NO_STRATEGY',selected:blocked?null:selected,candidates,independentCandidates,correlatedAlternatives,marketContext:{regime:c.regime,trend:c.trend,volatilityHigh:c.volatilityHigh,riskScore:c.riskScore,multiTimeframeConflict:c.multiTimeframeConflict},abstentionReasons,policy:{minimumFitScore,minimumSamplesForHistory:30,maxHistoryWeight:.4,opposingStrategyConflictMargin:8,testSetMayInfluenceSelection:false,correlationAdjustedSelection:true},strategyLibrary:{version:'dro-strategy-library-v1',totalBlueprints:DRO_STRATEGY_LIBRARY_SIZE,archetypes:new Set(DRO_STRATEGY_LIBRARY.map(x=>x.family)).size,supportedArchetypes:new Set(DRO_STRATEGY_LIBRARY.filter(x=>x.executionStatus==='SUPPORTED_FAMILY').map(x=>x.family)).size,researchOnlyArchetypes:new Set(DRO_STRATEGY_LIBRARY.filter(x=>x.executionStatus==='RESEARCH_ONLY').map(x=>x.family)).size,variantSelection:'PENDING_VARIANT_BACKTEST'}};
}
