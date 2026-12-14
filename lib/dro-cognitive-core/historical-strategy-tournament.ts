/**
 * Historical Strategy Tournament Engine (offline / paper only).
 *
 * All strategies share the same closed OHLCV window, execution model and costs.
 * Strategies requiring non-OHLCV evidence remain BLOCKED until a timestamped,
 * validated evidence series is supplied; this engine never fabricates it.
 */
import type { EvaluationCandle } from './walk-forward-evaluator';
import type { StrategyOutcomeRecord } from './strategy-competition';

export type TournamentCandle = EvaluationCandle & { volume: number };
export type TournamentSplit = 'TRAIN' | 'VALIDATION' | 'TEST';
export type TournamentStrategyId =
  | 'trend-following' | 'momentum-continuation' | 'mean-reversion'
  | 'volatility-breakout' | 'liquidity-imbalance' | 'orderflow-confirmation'
  | 'funding-contrarian' | 'open-interest-breakout' | 'liquidation-reversal'
  | 'multi-timeframe-confluence' | 'news-event-filter' | 'range-fade';

export type TournamentEvidence = {
  openTime: number;
  sourceId: string;
  observedAt: number;
  receivedAt: number;
  validated: true;
  orderBookImbalance?: number;
  tradesDelta?: number;
  fundingRate?: number;
  openInterestChangePct?: number;
  liquidationBuyNotional?: number;
  liquidationSellNotional?: number;
  higherTimeframeTrend?: 'UP' | 'DOWN' | 'SIDEWAYS';
  newsDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  newsValidated?: boolean;
};

export type TournamentConfig = {
  sourceId: string;
  symbol: string;
  interval: string;
  feeBpsPerSide?: number;
  slippageBpsPerSide?: number;
  trainRatio?: number;
  validationRatio?: number;
  testRatio?: number;
  minimumValidationSamples?: number;
  horizonBars?: number;
  evidenceMaxAgeMs?: number;
  minimumEvidenceCoveragePct?: number;
  stopAtrMultiple?: number;
  targetAtrMultiple?: number;
};

export type TournamentTrade = {
  id: string;
  strategyId: TournamentStrategyId;
  symbol: string;
  interval: string;
  split: TournamentSplit;
  regime: 'TREND_UP' | 'TREND_DOWN' | 'SIDEWAYS' | 'HIGH_VOLATILITY' | 'UNKNOWN';
  signalAt: number;
  entryAt: number;
  exitAt: number;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  exitReason: 'STOP_LOSS' | 'TAKE_PROFIT' | 'HORIZON';
  grossReturnPct: number;
  netReturnPct: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
};

export type TournamentStrategyResult = {
  strategyId: TournamentStrategyId;
  status: 'EVALUATED' | 'INSUFFICIENT_VALIDATION' | 'BLOCKED_MISSING_EVIDENCE';
  missingEvidence: string[];
  train: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  validation: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  test: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  selectionScore: number | null;
  regimeBreakdown: { regime: TournamentTrade['regime']; train: ReturnType<typeof metrics>; validation: ReturnType<typeof metrics>; test: ReturnType<typeof metrics> }[];
  trades: TournamentTrade[];
};

export type TournamentReport = {
  version: 'dro-historical-strategy-tournament-v1';
  generatedAt: number;
  source: { sourceId: string; symbol: string; interval: string; candleCount: number; firstOpenTime: number; lastCloseTime: number; evidenceSources: string[]; evidenceCoveragePct: number };
  execution: { entry: 'NEXT_CANDLE_OPEN'; ambiguousIntrabar: 'STOP_FIRST'; feeBpsPerSide: number; slippageBpsPerSide: number; horizonBars: number; stopAtrMultiple: number; targetAtrMultiple: number };
  partitions: { train: number; validation: number; test: number; purgedTrain: number; purgedValidation: number };
  policy: { selectionUses: 'VALIDATION_ONLY'; testSetIsReportingOnly: true; minimumValidationSamples: number };
  results: TournamentStrategyResult[];
  warnings: string[];
};

const STRATEGIES: { id: TournamentStrategyId; needs: string[] }[] = [
  { id: 'trend-following', needs: [] },
  { id: 'momentum-continuation', needs: [] },
  { id: 'mean-reversion', needs: [] },
  { id: 'volatility-breakout', needs: [] },
  { id: 'liquidity-imbalance', needs: ['orderBookImbalance'] },
  { id: 'orderflow-confirmation', needs: ['orderBookImbalance', 'tradesDelta'] },
  { id: 'funding-contrarian', needs: ['fundingRate'] },
  { id: 'open-interest-breakout', needs: ['openInterestChangePct', 'tradesDelta'] },
  { id: 'liquidation-reversal', needs: ['liquidationBuyNotional', 'liquidationSellNotional', 'tradesDelta'] },
  { id: 'multi-timeframe-confluence', needs: ['higherTimeframeTrend'] },
  { id: 'news-event-filter', needs: ['newsDirection', 'newsValidated'] },
  { id: 'range-fade', needs: [] },
];

const positive = (n: number) => Number.isFinite(n) && n > 0;
function validateCandles(candles: TournamentCandle[], now: number) {
  if (candles.length < 120) throw new Error('At least 120 closed candles are required for a meaningful tournament.');
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (![c.openTime,c.closeTime,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite) ||
        !Number.isSafeInteger(c.openTime) || !Number.isSafeInteger(c.closeTime) ||
        c.openTime < 0 || c.closeTime <= c.openTime || c.closeTime >= now ||
        !positive(c.open) || !positive(c.high) || !positive(c.low) || !positive(c.close) ||
        c.volume < 0 || c.high < Math.max(c.open,c.close) ||
        c.low > Math.min(c.open,c.close) || c.high < c.low)
      throw new Error(`Malformed OHLCV candle at index ${i}.`);
    if (i > 0 && c.openTime !== candles[i-1].closeTime + 1)
      throw new Error(`OHLCV series has a gap or overlap at index ${i}.`);
  }
}
function ema(values: number[], period: number, end: number) {
  if (end + 1 < period) return null;
  const k = 2 / (period + 1);
  let value = values[end + 1 - period];
  for (let i = end + 2 - period; i <= end; i++) value = values[i] * k + value * (1-k);
  return value;
}
function rsi(values: number[], period: number, end: number) {
  if (end < period) return null;
  let gains = 0, losses = 0;
  for (let i = end-period+1; i <= end; i++) {
    const d = values[i] - values[i-1];
    if (d > 0) gains += d; else losses -= d;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = (gains/period)/(losses/period);
  return 100 - 100/(1+rs);
}
function atr(c: TournamentCandle[], period: number, end: number) {
  if (end < period) return null;
  let total = 0;
  for (let i=end-period+1;i<=end;i++) total += Math.max(c[i].high-c[i].low,Math.abs(c[i].high-c[i-1].close),Math.abs(c[i].low-c[i-1].close));
  const result=total/period;
  return positive(result)?result:null;
}
function regimeAt(c: TournamentCandle[], i: number): TournamentTrade['regime'] {
  const a=atr(c,14,i), fast=ema(c.map(x=>x.close),12,i), slow=ema(c.map(x=>x.close),26,i);
  if(a===null||fast===null||slow===null)return 'UNKNOWN';
  if(a/c[i].close>.025)return 'HIGH_VOLATILITY';
  if(Math.abs(fast-slow)/c[i].close<.0025)return 'SIDEWAYS';
  return fast>slow?'TREND_UP':'TREND_DOWN';
}
function signalAt(id: TournamentStrategyId,c:TournamentCandle[],i:number,evidence:Map<number,TournamentEvidence>):'LONG'|'SHORT'|null{
  const closes=c.map(x=>x.close), current=c[i], fast=ema(closes,12,i), slow=ema(closes,26,i), strength=rsi(closes,14,i);
  const a=atr(c,14,i); if(fast===null||slow===null||strength===null||a===null)return null;
  const prev=c[i-1], avgVol=c.slice(i-20,i).reduce((s,x)=>s+x.volume,0)/20;
  const row=evidence.get(current.openTime);
  switch(id){
    case 'trend-following': return fast>slow&&current.close>fast?'LONG':fast<slow&&current.close<fast?'SHORT':null;
    case 'momentum-continuation': return fast>=slow&&strength>=55&&strength<78?'LONG':fast<=slow&&strength<=45&&strength>22?'SHORT':null;
    case 'mean-reversion': return strength<=28&&current.close>prev.close?'LONG':strength>=72&&current.close<prev.close?'SHORT':null;
    case 'volatility-breakout': {
      const high=Math.max(...c.slice(i-20,i).map(x=>x.high)), low=Math.min(...c.slice(i-20,i).map(x=>x.low));
      return current.close>high&&current.volume>avgVol*1.2?'LONG':current.close<low&&current.volume>avgVol*1.2?'SHORT':null;
    }
    case 'liquidity-imbalance': return row&&Number.isFinite(row.orderBookImbalance)?row.orderBookImbalance!>.18?'LONG':row.orderBookImbalance!<-.18?'SHORT':null:null;
    case 'orderflow-confirmation': return row&&Number.isFinite(row.orderBookImbalance)&&Number.isFinite(row.tradesDelta)?row.orderBookImbalance!>.12&&row.tradesDelta!>0?'LONG':row.orderBookImbalance!<-.12&&row.tradesDelta!<0?'SHORT':null:null;
    case 'funding-contrarian': return row&&Number.isFinite(row.fundingRate)?row.fundingRate!>.0008?'SHORT':row.fundingRate!<-.0008?'LONG':null:null;
    case 'open-interest-breakout': return row&&Number.isFinite(row.openInterestChangePct)&&Number.isFinite(row.tradesDelta)?row.openInterestChangePct!>.5&&row.tradesDelta!>0?'LONG':row.openInterestChangePct!>.5&&row.tradesDelta!<0?'SHORT':null:null;
    case 'liquidation-reversal': return row&&Number.isFinite(row.liquidationBuyNotional)&&Number.isFinite(row.liquidationSellNotional)&&Number.isFinite(row.tradesDelta)?row.liquidationSellNotional!>row.liquidationBuyNotional!*1.5&&row.tradesDelta!>0?'LONG':row.liquidationBuyNotional!>row.liquidationSellNotional!*1.5&&row.tradesDelta!<0?'SHORT':null:null;
    case 'multi-timeframe-confluence': return row?.higherTimeframeTrend==='UP'&&fast>slow?'LONG':row?.higherTimeframeTrend==='DOWN'&&fast<slow?'SHORT':null;
    case 'news-event-filter': return row?.newsValidated===true&&row.newsDirection==='BULLISH'&&fast>slow?'LONG':row?.newsValidated===true&&row.newsDirection==='BEARISH'&&fast<slow?'SHORT':null;
    case 'range-fade': {
      const high=Math.max(...c.slice(i-20,i).map(x=>x.high)), low=Math.min(...c.slice(i-20,i).map(x=>x.low));
      return regimeAt(c,i)==='SIDEWAYS'&&current.low<=low+a*.15&&strength<38&&current.close>current.open?'LONG':
        regimeAt(c,i)==='SIDEWAYS'&&current.high>=high-a*.15&&strength>62&&current.close<current.open?'SHORT':null;
    }
  }
}
function metrics(trades:TournamentTrade[]){
  if(!trades.length)return {samples:0,expectancyPct:null as number|null,winRatePct:null as number|null,profitFactor:null as number|null,maxDrawdownPct:null as number|null};
  const returns=trades.map(t=>t.netReturnPct),wins=returns.filter(x=>x>0),losses=returns.filter(x=>x<0);
  let equity=1,peak=1,dd=0;
  for(const r of returns){equity*=1+r/100;peak=Math.max(peak,equity);if(peak>0)dd=Math.max(dd,(peak-equity)/peak*100);}
  const gp=wins.reduce((s,x)=>s+x,0),gl=Math.abs(losses.reduce((s,x)=>s+x,0));
  return {samples:returns.length,expectancyPct:Number((returns.reduce((s,x)=>s+x,0)/returns.length).toFixed(6)),
    winRatePct:Number((wins.length/returns.length*100).toFixed(4)),
    profitFactor:gl?Number((gp/gl).toFixed(5)):gp>0?null:0,maxDrawdownPct:Number(dd.toFixed(5))};
}

/**
 * Runs identical, disjoint chronological partitions for each strategy.
 * Signals are formed at candle close and entries occur at the next candle open.
 * A trade is discarded if its full outcome would cross its partition boundary.
 */
export function runHistoricalStrategyTournament(input:{
  candles:TournamentCandle[];
  config:TournamentConfig;
  evidence?:TournamentEvidence[];
  now?:number;
}):TournamentReport{
  const {candles,config}=input; const now=input.now??Date.now();
  if(!Number.isSafeInteger(now)||now<=0)throw new Error('Tournament clock must be a positive safe integer timestamp.');
  validateCandles(candles,now);
  if(!config.sourceId?.trim()||! /^[A-Z0-9]{2,30}$/.test(config.symbol.toUpperCase())||!config.interval.trim())throw new Error('A valid source identity, symbol and interval are required.');
  const fee=config.feeBpsPerSide??5,slippage=config.slippageBpsPerSide??2;
  const horizon=config.horizonBars??12;
  if(!Number.isSafeInteger(horizon)||horizon<2||horizon>100)throw new Error('Horizon must be an integer between 2 and 100 bars.');
  const evidenceMaxAgeMs=config.evidenceMaxAgeMs??600_000;
  if(!Number.isFinite(evidenceMaxAgeMs)||evidenceMaxAgeMs<=0)throw new Error('Evidence freshness budget must be positive.');
  const minimumEvidenceCoveragePct=config.minimumEvidenceCoveragePct??70;
  if(!Number.isFinite(minimumEvidenceCoveragePct)||minimumEvidenceCoveragePct<=0||minimumEvidenceCoveragePct>100)throw new Error('Minimum evidence coverage must be within (0, 100].');
  const stopMult=config.stopAtrMultiple??1.5,targetMult=config.targetAtrMultiple??2.25;
  if(![fee,slippage,stopMult,targetMult].every(Number.isFinite)||fee<0||slippage<0||fee>1000||slippage>1000||stopMult<.1||stopMult>20||targetMult<.1||targetMult>20)throw new Error('Execution cost and risk parameters are invalid.');
  const minSamples=config.minimumValidationSamples??30;
  if(!Number.isSafeInteger(minSamples)||minSamples<2||minSamples>10000)throw new Error('Minimum validation sample count must be an integer between 2 and 10000.');
  const ratios={train:config.trainRatio??.6,validation:config.validationRatio??.2,test:config.testRatio??.2};
  if(Object.values(ratios).some(x=>!Number.isFinite(x)||x<=0)||Math.abs(ratios.train+ratios.validation+ratios.test-1)>1e-9)throw new Error('Partition ratios must be positive and sum to one.');
  const n=candles.length, trainEnd=Math.floor(n*ratios.train), validationEnd=Math.floor(n*(ratios.train+ratios.validation));
  if(trainEnd<40||validationEnd<=trainEnd||validationEnd>=n)throw new Error('Not enough candles for requested chronological partitions.');
  const evidenceMap=new Map<number,TournamentEvidence>();
  const candleByOpenTime=new Map(candles.map(c=>[c.openTime,c]));
  for(const e of input.evidence??[]){
    if(!Number.isSafeInteger(e.openTime)||e.openTime<0||evidenceMap.has(e.openTime))throw new Error('Evidence timestamps must be unique non-negative integers.');
    const candle=candleByOpenTime.get(e.openTime);
    if(!candle||e.validated!==true||!e.sourceId?.trim()||!Number.isSafeInteger(e.observedAt)||
       !Number.isSafeInteger(e.receivedAt)||e.observedAt<candle.openTime||e.observedAt>candle.closeTime||
       e.receivedAt<e.observedAt||e.receivedAt>now||e.receivedAt-e.observedAt>evidenceMaxAgeMs)
      continue;
    if((e.orderBookImbalance!==undefined&&(!Number.isFinite(e.orderBookImbalance)||e.orderBookImbalance < -1||e.orderBookImbalance>1))||
       (e.tradesDelta!==undefined&&!Number.isFinite(e.tradesDelta))||
       (e.fundingRate!==undefined&&(!Number.isFinite(e.fundingRate)||Math.abs(e.fundingRate)>.05))||
       (e.openInterestChangePct!==undefined&&(!Number.isFinite(e.openInterestChangePct)||Math.abs(e.openInterestChangePct)>100))||
       (e.liquidationBuyNotional!==undefined&&(!Number.isFinite(e.liquidationBuyNotional)||e.liquidationBuyNotional<0))||
       (e.liquidationSellNotional!==undefined&&(!Number.isFinite(e.liquidationSellNotional)||e.liquidationSellNotional<0))||
       (e.higherTimeframeTrend!==undefined&&!['UP','DOWN','SIDEWAYS'].includes(e.higherTimeframeTrend))||
       (e.newsDirection!==undefined&&!['BULLISH','BEARISH','NEUTRAL'].includes(e.newsDirection)))
      continue;
    evidenceMap.set(e.openTime,e);
  }
  const splitOf=(index:number):TournamentSplit=>index<trainEnd?'TRAIN':index<validationEnd?'VALIDATION':'TEST';
  const tradesByStrategy=new Map<TournamentStrategyId,TournamentTrade[]>();
  const missingByStrategy=new Map<TournamentStrategyId,string[]>();
  for(const def of STRATEGIES){
    const missing=def.needs.filter(field=>{const covered=[...evidenceMap.values()].filter(e=>field==='newsValidated'?e.newsValidated===true:e[field as keyof TournamentEvidence]!==undefined&&e[field as keyof TournamentEvidence]!==null).length;return covered/n*100<minimumEvidenceCoveragePct;});
    missingByStrategy.set(def.id,missing);
    const trades:TournamentTrade[]=[];
    if(!missing.length){
      let nextAllowed=0;
      for(let i=40;i<n-horizon-1;i++){
        if(i<nextAllowed)continue;
        const split=splitOf(i);
        const entryIndex=i+1, exitLimit=entryIndex+horizon;
        const boundary=split==='TRAIN'?trainEnd:split==='VALIDATION'?validationEnd:n;
        if(exitLimit>=boundary)continue;
        const side=signalAt(def.id,candles,i,evidenceMap); if(!side)continue;
        const a=atr(candles,14,i); if(a===null)continue;
        const entry=candles[entryIndex].open;
        const stop=side==='LONG'?entry-a*stopMult:entry+a*stopMult;
        const target=side==='LONG'?entry+a*targetMult:entry-a*targetMult;
        let exit=candles[exitLimit].close,reason:TournamentTrade['exitReason']='HORIZON',exitIndex=exitLimit;
        for(let j=entryIndex;j<=exitLimit;j++){
          const bar=candles[j],stopHit=side==='LONG'?bar.low<=stop:bar.high>=stop,targetHit=side==='LONG'?bar.high>=target:bar.low<=target;
          if(stopHit||targetHit){
            // Gap-through fills are conservatively priced at the worse opening price.
            if(stopHit){exit=side==='LONG'?Math.min(stop,bar.open):Math.max(stop,bar.open);reason='STOP_LOSS';}
            else {exit=target;reason='TAKE_PROFIT';}
            exitIndex=j;break;
          }
        }
        const gross=side==='LONG'?(exit-entry)/entry*100:(entry-exit)/entry*100;
        const net=gross-2*(fee+slippage)/100;
        trades.push({id:`${config.sourceId.trim()}:${config.symbol.toUpperCase()}:${config.interval}:${def.id}:${candles[i].openTime}`,strategyId:def.id,symbol:config.symbol.toUpperCase(),interval:config.interval,split,regime:regimeAt(candles,i),signalAt:candles[i].closeTime,entryAt:candles[entryIndex].openTime,exitAt:candles[exitIndex].closeTime,side,entryPrice:entry,exitPrice:exit,exitReason:reason,grossReturnPct:Number(gross.toFixed(6)),netReturnPct:Number(net.toFixed(6)),feeBpsPerSide:fee,slippageBpsPerSide:slippage});
        nextAllowed=exitIndex+1;
      }
    }
    tradesByStrategy.set(def.id,trades);
  }
  const results=STRATEGIES.map(def=>{
    const missing=missingByStrategy.get(def.id)!;const trades=tradesByStrategy.get(def.id)!;
    const train=metrics(trades.filter(t=>t.split==='TRAIN')),validation=metrics(trades.filter(t=>t.split==='VALIDATION')),test=metrics(trades.filter(t=>t.split==='TEST'));
    const eligible=!missing.length&&validation.samples>=minSamples;
    const se=validation.samples>1?Math.sqrt(trades.filter(t=>t.split==='VALIDATION').reduce((s,t)=>s+(t.netReturnPct-(validation.expectancyPct??0))**2,0)/(validation.samples-1)/validation.samples):null;
    const lcb=se===null?null:(validation.expectancyPct??0)-1.96*se;
    const pf=validation.profitFactor===null?0:Math.min(3,validation.profitFactor);
    const score=eligible?Number(Math.max(-5,Math.min(5,((lcb??0)+Math.max(-1,Math.min(1,(pf-1)*.35))-(validation.maxDrawdownPct??0)*.18)*Math.min(.4,validation.samples/(validation.samples+30)))).toFixed(5)):null;
    const regimeBreakdown=[...new Set(trades.map(t=>t.regime))].sort().map(regime=>{const scoped=trades.filter(t=>t.regime===regime);return {regime,train:metrics(scoped.filter(t=>t.split==='TRAIN')),validation:metrics(scoped.filter(t=>t.split==='VALIDATION')),test:metrics(scoped.filter(t=>t.split==='TEST'))};});
    return {strategyId:def.id,status:missing.length?'BLOCKED_MISSING_EVIDENCE':eligible?'EVALUATED':'INSUFFICIENT_VALIDATION',missingEvidence:missing,train,validation,test,selectionScore:score,regimeBreakdown,trades} as TournamentStrategyResult;
  }).sort((a,b)=>(b.selectionScore??-Infinity)-(a.selectionScore??-Infinity)||a.strategyId.localeCompare(b.strategyId));
  return {version:'dro-historical-strategy-tournament-v1',generatedAt:input.now??Date.now(),
    source:{sourceId:config.sourceId.trim(),symbol:config.symbol.toUpperCase(),interval:config.interval,candleCount:n,firstOpenTime:candles[0].openTime,lastCloseTime:candles[n-1].closeTime,evidenceSources:[...new Set([...evidenceMap.values()].map(e=>e.sourceId))].sort(),evidenceCoveragePct:Number((evidenceMap.size/n*100).toFixed(2))},
    execution:{entry:'NEXT_CANDLE_OPEN',ambiguousIntrabar:'STOP_FIRST',feeBpsPerSide:fee,slippageBpsPerSide:slippage,horizonBars:horizon,stopAtrMultiple:stopMult,targetAtrMultiple:targetMult},
    partitions:{train:trainEnd,validation:validationEnd-trainEnd,test:n-validationEnd,purgedTrain:Math.min(horizon+1,Math.max(0,trainEnd-40)),purgedValidation:Math.min(horizon+1,Math.max(0,validationEnd-trainEnd))},
    policy:{selectionUses:'VALIDATION_ONLY',testSetIsReportingOnly:true,minimumValidationSamples:minSamples},results,
    warnings:['No live orders are created.','Strategies requiring absent evidence are blocked, not approximated.','Trade labels crossing a partition boundary are discarded; TEST results never affect selection.','Costs are explicit simulation assumptions, not exchange fills.','Auxiliary evidence is accepted only with source identity, validated status, candle-aligned observation time and bounded receipt age.','Evidence-dependent strategies require the configured minimum historical evidence coverage across the full candle window.']};
}


/** Converts matured tournament trades into the existing strategy ledger format.
 * The chronological split is copied verbatim; this function never infers it.
 */
export function toStrategyOutcomeRecords(report: TournamentReport): StrategyOutcomeRecord[] {
  return report.results.flatMap(result => result.trades.map(trade => ({
    id: trade.id,
    strategyId: trade.strategyId,
    symbol: trade.symbol,
    interval: trade.interval,
    regime: trade.regime,
    timestamp: trade.signalAt,
    maturedAt: trade.exitAt,
    split: trade.split,
    netReturnPct: trade.netReturnPct,
  })));
}
