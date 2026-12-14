/**
 * DRO counterfactual path evaluator and chronological walk-forward utilities.
 *
 * This module is deliberately offline/paper-only. It evaluates a recorded hypothesis
 * against closed OHLC candles; it never creates orders or claims calibrated probabilities.
 */
export type EvaluationCandle = {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

export type TradeHypothesis = {
  predictionAt: number;
  side: 'LONG' | 'SHORT';
  entry: number;
  stopLoss: number;
  takeProfit: number;
  horizonMs: number;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
};

export type PathEvaluation = {
  status: 'EVALUATED' | 'INCOMPLETE' | 'INVALID';
  exitReason: 'STOP_LOSS' | 'TAKE_PROFIT' | 'HORIZON' | null;
  exitPrice: number | null;
  exitAt: number | null;
  grossReturnPct: number | null;
  netReturnPct: number | null;
  maxFavorableExcursionPct: number | null;
  maxAdverseExcursionPct: number | null;
  noTrade: { returnPct: 0; avoidedLossPct: number; missedGainPct: number } | null;
  reason: string;
};

const finitePositive = (n: number) => Number.isFinite(n) && n > 0;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function invalid(reason: string): PathEvaluation {
  return { status: 'INVALID', exitReason: null, exitPrice: null, exitAt: null,
    grossReturnPct: null, netReturnPct: null, maxFavorableExcursionPct: null,
    maxAdverseExcursionPct: null, noTrade: null, reason };
}

/**
 * Requires a contiguous sequence of fully closed candles starting after the
 * prediction timestamp and reaching the full horizon. A candle touching both
 * stop and target is conservatively scored as STOP_LOSS (intrabar order unknown).
 */
export function evaluateHypothesisPath(
  hypothesis: TradeHypothesis,
  history: EvaluationCandle[],
  now = Date.now(),
): PathEvaluation {
  const h = hypothesis;
  if (!Number.isFinite(h.predictionAt) || !finitePositive(h.entry) ||
      !finitePositive(h.stopLoss) || !finitePositive(h.takeProfit) ||
      !Number.isFinite(h.horizonMs) || h.horizonMs <= 0 ||
      !Number.isFinite(h.feeBpsPerSide) || h.feeBpsPerSide < 0 ||
      !Number.isFinite(h.slippageBpsPerSide) || h.slippageBpsPerSide < 0 ||
      (h.side !== 'LONG' && h.side !== 'SHORT')) return invalid('Hypothesis fields are invalid.');
  if (h.side === 'LONG' ? !(h.stopLoss < h.entry && h.takeProfit > h.entry)
                        : !(h.takeProfit < h.entry && h.stopLoss > h.entry))
    return invalid('Stop-loss and take-profit are not on the correct side of entry.');

  const horizonEnd = h.predictionAt + h.horizonMs;
  if (horizonEnd > now) return { ...invalid('Evaluation horizon has not matured.'), status: 'INCOMPLETE' };
  const sorted = [...history].sort((a, b) => a.openTime - b.openTime);
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    if (![c.openTime,c.closeTime,c.open,c.high,c.low,c.close].every(Number.isFinite) ||
        !Number.isSafeInteger(c.openTime) || !Number.isSafeInteger(c.closeTime) ||
        c.closeTime <= c.openTime || !finitePositive(c.open) || !finitePositive(c.high) ||
        !finitePositive(c.low) || !finitePositive(c.close) ||
        c.high < Math.max(c.open,c.close) || c.low > Math.min(c.open,c.close) || c.high < c.low)
      return invalid('History contains a malformed OHLC candle.');
    if (i > 0 && c.openTime < sorted[i-1].closeTime)
      return invalid('History contains overlapping candles.');
  }
  const path = sorted.filter(c => c.openTime >= h.predictionAt && c.closeTime <= horizonEnd && c.closeTime <= now);
  if (!path.length || path[0].openTime !== h.predictionAt)
    return { ...invalid('A candle must start exactly at prediction time; partial pre-prediction candle data is excluded.'), status: 'INCOMPLETE' };
  if (path[path.length-1].closeTime < horizonEnd)
    return { ...invalid('Closed candle history does not cover the complete prediction horizon.'), status: 'INCOMPLETE' };
  const duration = path[0].closeTime - path[0].openTime;
  if (!Number.isFinite(duration) || duration <= 0) return invalid('Candle duration is invalid.');
  for (let i = 1; i < path.length; i++) {
    if (path[i].openTime !== path[i-1].closeTime)
      return { ...invalid('Candle history has a gap; path metrics are not trustworthy.'), status: 'INCOMPLETE' };
  }

  let favorable = 0, adverse = 0;
  let exitPrice = path[path.length-1].close;
  let exitAt = path[path.length-1].closeTime;
  let exitReason: PathEvaluation['exitReason'] = 'HORIZON';
  for (const c of path) {
    const fav = h.side === 'LONG' ? (c.high-h.entry)/h.entry*100 : (h.entry-c.low)/h.entry*100;
    const adv = h.side === 'LONG' ? (h.entry-c.low)/h.entry*100 : (c.high-h.entry)/h.entry*100;
    favorable = Math.max(favorable, fav);
    adverse = Math.max(adverse, adv);
    const stopHit = h.side === 'LONG' ? c.low <= h.stopLoss : c.high >= h.stopLoss;
    const targetHit = h.side === 'LONG' ? c.high >= h.takeProfit : c.low <= h.takeProfit;
    if (stopHit || targetHit) {
      // Unknown intrabar ordering: always assume the adverse stop was first.
      exitReason = stopHit ? 'STOP_LOSS' : 'TAKE_PROFIT';
      exitPrice = stopHit ? h.stopLoss : h.takeProfit;
      exitAt = c.closeTime;
      break;
    }
  }
  const gross = h.side === 'LONG' ? (exitPrice-h.entry)/h.entry*100 : (h.entry-exitPrice)/h.entry*100;
  const roundTripCostPct = 2 * (h.feeBpsPerSide + h.slippageBpsPerSide) / 100;
  const net = gross - roundTripCostPct;
  return {
    status: 'EVALUATED', exitReason, exitPrice, exitAt,
    grossReturnPct: Number(gross.toFixed(6)),
    netReturnPct: Number(net.toFixed(6)),
    maxFavorableExcursionPct: Number(clamp(favorable, -100, 1000).toFixed(6)),
    maxAdverseExcursionPct: Number(clamp(adverse, 0, 1000).toFixed(6)),
    noTrade: { returnPct: 0, avoidedLossPct: Number(Math.max(0,-net).toFixed(6)), missedGainPct: Number(Math.max(0,net).toFixed(6)) },
    reason: exitReason === 'HORIZON' ? 'Full closed-candle horizon evaluated.' :
      exitReason === 'STOP_LOSS' ? 'Stop touched; conservative stop-first rule applied.' :
      'Target touched before any stop touch in the available candle sequence.',
  };
}


export type DirectionalForecastEvaluation = {
  status: 'EVALUATED' | 'INCOMPLETE' | 'INVALID';
  entryPrice: number | null;
  exitPrice: number | null;
  exitAt: number | null;
  grossReturnPct: number | null;
  netReturnPct: number | null;
  maxFavorableExcursionPct: number | null;
  maxAdverseExcursionPct: number | null;
  noTrade: { returnPct: 0; avoidedLossPct: number; missedGainPct: number } | null;
  reason: string;
};

/**
 * Evaluates a directional forecast at the next candle boundary, entering at that
 * candle's open and exiting at the fixed horizon close. Only complete, contiguous
 * closed candles are eligible. This is a paper evaluation, not a fill simulation.
 */
export function evaluateDirectionalForecastPath(
  input: { predictionAt: number; side: 'LONG' | 'SHORT'; horizonMs: number; feeBpsPerSide: number; slippageBpsPerSide: number },
  history: EvaluationCandle[],
  now = Date.now(),
): DirectionalForecastEvaluation {
  const invalidResult = (status: DirectionalForecastEvaluation['status'], reason: string): DirectionalForecastEvaluation =>
    ({ status, entryPrice: null, exitPrice: null, exitAt: null, grossReturnPct: null, netReturnPct: null,
       maxFavorableExcursionPct: null, maxAdverseExcursionPct: null, noTrade: null, reason });
  if (!Number.isSafeInteger(input.predictionAt) || input.predictionAt < 0 ||
      !Number.isFinite(input.horizonMs) || input.horizonMs <= 0 ||
      !Number.isFinite(input.feeBpsPerSide) || input.feeBpsPerSide < 0 ||
      !Number.isFinite(input.slippageBpsPerSide) || input.slippageBpsPerSide < 0 ||
      (input.side !== 'LONG' && input.side !== 'SHORT'))
    return invalidResult('INVALID', 'Directional forecast fields are invalid.');
  const horizonEnd = input.predictionAt + input.horizonMs;
  if (!Number.isSafeInteger(horizonEnd) || horizonEnd > now)
    return invalidResult('INCOMPLETE', 'Forecast horizon has not matured.');
  const sorted = [...history].sort((a,b)=>a.openTime-b.openTime);
  for (let i=0;i<sorted.length;i++) {
    const c=sorted[i];
    if (![c.openTime,c.closeTime,c.open,c.high,c.low,c.close].every(Number.isFinite) ||
        !Number.isSafeInteger(c.openTime) || !Number.isSafeInteger(c.closeTime) ||
        c.closeTime<=c.openTime || !finitePositive(c.open) || !finitePositive(c.high) ||
        !finitePositive(c.low) || !finitePositive(c.close) ||
        c.high<Math.max(c.open,c.close) || c.low>Math.min(c.open,c.close) || c.high<c.low)
      return invalidResult('INVALID','History contains a malformed OHLC candle.');
    if (i>0 && sorted[i-1].closeTime >= c.openTime)
      return invalidResult('INVALID','History contains overlapping candles.');
  }
  const path=sorted.filter(c=>c.openTime>=input.predictionAt && c.closeTime<horizonEnd && c.closeTime<now);
  if (!path.length || path[0].openTime!==input.predictionAt)
    return invalidResult('INCOMPLETE','No fully closed candle begins exactly at the forecast entry boundary.');
  if (path[path.length-1].closeTime+1<horizonEnd)
    return invalidResult('INCOMPLETE','Closed candles do not cover the full forecast horizon.');
  for(let i=1;i<path.length;i++){
    if(path[i].openTime!==path[i-1].closeTime+1)
      return invalidResult('INCOMPLETE','Candle history contains a gap; forecast outcome is not scored.');
  }
  const entry=path[0].open, exit=path[path.length-1].close;
  if(!finitePositive(entry)||!finitePositive(exit))return invalidResult('INVALID','Entry or exit price is invalid.');
  let favorable=0, adverse=0;
  for(const c of path){
    favorable=Math.max(favorable,input.side==='LONG'?(c.high-entry)/entry*100:(entry-c.low)/entry*100);
    adverse=Math.max(adverse,input.side==='LONG'?(entry-c.low)/entry*100:(c.high-entry)/entry*100);
  }
  const gross=input.side==='LONG'?(exit-entry)/entry*100:(entry-exit)/entry*100;
  const costs=2*(input.feeBpsPerSide+input.slippageBpsPerSide)/100;
  const net=gross-costs;
  return {status:'EVALUATED',entryPrice:entry,exitPrice:exit,exitAt:path[path.length-1].closeTime,
    grossReturnPct:Number(gross.toFixed(6)),netReturnPct:Number(net.toFixed(6)),
    maxFavorableExcursionPct:Number(clamp(favorable,-100,1000).toFixed(6)),
    maxAdverseExcursionPct:Number(clamp(adverse,0,1000).toFixed(6)),
    noTrade:{returnPct:0,avoidedLossPct:Number(Math.max(0,-net).toFixed(6)),missedGainPct:Number(Math.max(0,net).toFixed(6))},
    reason:'Fixed-horizon directional forecast scored on fully closed contiguous candles; fees and slippage are explicit.'};
}

export type WalkForwardSplit<T> = {
  train: T[];
  validation: T[];
  test: T[];
  trainEnd: number | null;
  validationEnd: number | null;
  testEnd: number | null;
};

/** Chronological split only; caller supplies rows with an auditable timestamp. */
export function splitWalkForward<T>(
  rows: T[],
  timestampOf: (row: T) => number,
  ratios = { train: 0.6, validation: 0.2, test: 0.2 },
): WalkForwardSplit<T> {
  const values = [ratios.train, ratios.validation, ratios.test];
  if (values.some(v => !Number.isFinite(v) || v <= 0) ||
      Math.abs(values.reduce((a,b)=>a+b,0)-1) > 1e-9)
    throw new Error('Walk-forward ratios must be positive and sum to 1.');
  const ordered = [...rows].sort((a,b)=>timestampOf(a)-timestampOf(b));
  const times = ordered.map(timestampOf);
  if (times.some(t=>!Number.isFinite(t)) || times.some((t,i)=>i>0&&t<=times[i-1]))
    throw new Error('Walk-forward timestamps must be finite and unique.');
  if (ordered.length < 5) throw new Error('At least five observations are required for chronological evaluation.');
  const trainEnd = Math.max(1,Math.floor(ordered.length*ratios.train));
  const validationEnd = Math.max(trainEnd+1,Math.floor(ordered.length*(ratios.train+ratios.validation)));
  if (validationEnd >= ordered.length) throw new Error('Ratios leave no independent test observations.');
  const train=ordered.slice(0,trainEnd), validation=ordered.slice(trainEnd,validationEnd), test=ordered.slice(validationEnd);
  return { train, validation, test, trainEnd:times[trainEnd-1]??null,
    validationEnd:times[validationEnd-1]??null, testEnd:times.at(-1)??null };
}


export type PurgedWalkForwardSplit<T> = WalkForwardSplit<T> & {
  purgedTrain: number;
  purgedValidation: number;
};

/**
 * Chronological walk-forward split with label-overlap purging.
 * Rows whose outcome window reaches into the next partition are removed from
 * the earlier partition, preventing overlapping forecast horizons from leaking.
 */
export function splitPurgedWalkForward<T>(
  rows: T[],
  timestampOf: (row: T) => number,
  labelEndOf: (row: T) => number,
  ratios = { train: 0.6, validation: 0.2, test: 0.2 },
): PurgedWalkForwardSplit<T> {
  for(const row of rows){const start=timestampOf(row),end=labelEndOf(row);if(!Number.isFinite(end)||end<start)throw new Error('Every label end must be finite and no earlier than its observation timestamp.');}
  const base=splitWalkForward(rows,timestampOf,ratios);
  const validationStart=timestampOf(base.validation[0]);
  const testStart=timestampOf(base.test[0]);
  const train=base.train.filter(row=>Number.isFinite(labelEndOf(row))&&labelEndOf(row)<validationStart);
  const validation=base.validation.filter(row=>Number.isFinite(labelEndOf(row))&&labelEndOf(row)<testStart);
  if(!train.length||!validation.length||!base.test.length)
    throw new Error('Purging removed an entire partition; more observations or shorter horizons are required.');
  return {...base,train,validation,test:base.test,
    trainEnd:timestampOf(train[train.length-1]),
    validationEnd:timestampOf(validation[validation.length-1]),
    testEnd:timestampOf(base.test[base.test.length-1]),
    purgedTrain:base.train.length-train.length,
    purgedValidation:base.validation.length-validation.length};
}

export function summarizeNetReturns(returns: number[]) {
  const valid=returns.filter(Number.isFinite);
  if(valid.length!==returns.length) throw new Error('Returns must all be finite.');
  const wins=valid.filter(x=>x>0), losses=valid.filter(x=>x<0);
  const grossProfit=wins.reduce((s,x)=>s+x,0), grossLoss=Math.abs(losses.reduce((s,x)=>s+x,0));
  let equity=0, peak=0, maxDrawdown=0;
  for(const value of valid){equity+=value;peak=Math.max(peak,equity);maxDrawdown=Math.max(maxDrawdown,peak-equity);}
  return { samples:valid.length, winRate:valid.length?wins.length/valid.length:null,
    expectancyPct:valid.length?valid.reduce((s,x)=>s+x,0)/valid.length:null,
    profitFactor:grossLoss>0?grossProfit/grossLoss:grossProfit>0?null:0,
    maxDrawdownPct:Number(maxDrawdown.toFixed(6)) };
}
