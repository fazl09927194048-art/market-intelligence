/**
 * Variant-level, offline Walk-Forward evaluator for the DRO strategy library.
 *
 * All 512 blueprints receive the same chronological candles and execution-cost
 * assumptions. TRAIN is diagnostic, VALIDATION alone selects a variant, and
 * TEST is a sealed reporting partition. Auxiliary-data families fail closed.
 * No exchange orders or live-trading actions are performed.
 */
import { createHash } from 'node:crypto';
import { calculateTradeFundingReturnPct, hasCompleteFundingCoverage, type HistoricalFundingEvent, type FundingCoverage } from '../historical-futures-funding';
import {
  DRO_STRATEGY_LIBRARY,
  type StrategyBlueprint,
  type StrategyLibraryFamily,
} from './strategy-library';

export type VariantCandle = {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type VariantWalkForwardConfig = {
  sourceId: string;
  symbol: string;
  interval: string;
  feeBpsPerSide?: number;
  slippageBpsPerSide?: number;
  horizonBars?: number;
  trainRatio?: number;
  validationRatio?: number;
  testRatio?: number;
  minimumValidationSamples?: number;
  maximumDrawdownPct?: number;
  stopAtrMultiple?: number;
  fundingEvents?: HistoricalFundingEvent[];
  fundingCoverage?: FundingCoverage[];
};

export type VariantMetrics = {
  samples: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  expectancyPct: number | null;
  profitFactor: number | null;
  maxDrawdownPct: number | null;
  standardErrorPct: number | null;
  expectancyLowerBoundPct: number | null;
};

export type VariantWalkForwardRow = {
  strategyId: string;
  family: StrategyLibraryFamily;
  parameters: StrategyBlueprint['parameters'];
  status: 'INSUFFICIENT_VALIDATION' | 'BLOCKED_MISSING_EVIDENCE' | 'RESEARCH_ONLY';
  missingEvidence: string[];
  train: VariantMetrics;
  validation: VariantMetrics;
  test: VariantMetrics;
  selectionScore: number | null;
  researchScore: number | null;
  trades: { split: 'TRAIN' | 'VALIDATION' | 'TEST'; signalAt: number; entryAt: number; exitAt: number; side: 'LONG' | 'SHORT'; netReturnPct: number; entryPrice: number; fundingReturnPct: number | null; fundingCoverageComplete: boolean }[];
  fundingCoverageComplete: boolean;
  purgedTrainSignals: number;
  purgedValidationSignals: number;
};

export type VariantWalkForwardReport = {
  version: 'dro-variant-walk-forward-v1';
  generatedAt: number;
  source: { sourceId: string; symbol: string; interval: string; candleCount: number; datasetFingerprint: string; splitId: string };
  partitions: { trainCandles: number; validationCandles: number; testCandles: number; purgedTrainSignals: number; purgedValidationSignals: number };
  execution: { entry: 'NEXT_CANDLE_OPEN'; ambiguousIntrabar: 'STOP_FIRST'; horizonBars: number; feeBpsPerSide: number; slippageBpsPerSide: number; stopAtrMultiple: number };
  policy: { totalVariants: number; distinctFamilies: number; familyAdjustedRanking: true; validationOnlySelection: true; testSetReportingOnly: true; minimumValidationSamples: number; maximumDrawdownPct: number; confidenceZScore: number; multipleComparisonCorrection: 'BONFERRONI_512_VARIANTS' };
  status: 'FUNDING_COVERAGE_INCOMPLETE' | 'NO_VALIDATED_VARIANT';
  funding: { eventsLoaded: number; coveredTradeCount: number; uncoveredTradeCount: number; coverageComplete: boolean };
  selected: null;
  researchLeader: VariantWalkForwardRow | null;
  /** Best validation-qualified parameter variant per family; diagnostic only, never a live selection. */
  familyLeaders: VariantWalkForwardRow[];
  results: VariantWalkForwardRow[];
  warnings: string[];
};

type Split = 'TRAIN' | 'VALIDATION' | 'TEST';
type Trade = VariantWalkForwardRow['trades'][number];
const finite = (n: number) => Number.isFinite(n);
const positive = (n: number) => finite(n) && n > 0;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
// One-sided family-wise alpha ~= 0.05 across 512 candidate variants.
const MULTIPLE_TEST_Z = 3.72;

function expectedCandleCloseTime(openTime:number,interval:string):number|null {
  const match=interval.match(/^(\d+)(m|h|d|w|M)$/);
  if(!match)return null;
  const amount=Number(match[1]),unit=match[2];
  if(!Number.isSafeInteger(amount)||amount<1||amount>1000)return null;
  const minute=60_000,hour=60*minute,day=24*hour;
  if(unit==='m'||unit==='h'||unit==='d'||unit==='w'){
    const duration=amount*(unit==='m'?minute:unit==='h'?hour:unit==='d'?day:7*day);
    const alignment=unit==='w'?3*day:0;
    if((openTime+alignment)%duration!==0)return null;
    return openTime+duration-1;
  }
  const date=new Date(openTime);
  if(!Number.isFinite(date.getTime())||date.getUTCDate()!==1||date.getUTCHours()!==0||date.getUTCMinutes()!==0||date.getUTCSeconds()!==0||date.getUTCMilliseconds()!==0)return null;
  const monthIndex=date.getUTCFullYear()*12+date.getUTCMonth();
  if(monthIndex%amount!==0)return null;
  const next=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+amount,1));
  return next.getTime()-1;
}
function validateCandles(candles: VariantCandle[], now: number): void {
  if (candles.length < 180) throw new Error('At least 180 closed candles are required for variant walk-forward evaluation.');
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (![c.openTime,c.closeTime,c.open,c.high,c.low,c.close,c.volume].every(finite) ||
        !Number.isSafeInteger(c.openTime) || !Number.isSafeInteger(c.closeTime) ||
        c.openTime < 0 || c.closeTime <= c.openTime || c.closeTime >= now ||
        !positive(c.open) || !positive(c.high) || !positive(c.low) || !positive(c.close) ||
        c.volume < 0 || c.high < Math.max(c.open,c.close) ||
        c.low > Math.min(c.open,c.close) || c.high < c.low) {
      throw new Error(`Malformed or unclosed OHLCV candle at index ${i}.`);
    }
    if (i > 0 && c.openTime !== candles[i - 1].closeTime + 1) {
      throw new Error(`Candle history has a gap or overlap at index ${i}.`);
    }
  }
}

function ema(values: number[], period: number, end: number): number | null {
  if (end + 1 < period) return null;
  const k = 2 / (period + 1);
  let value = values[end + 1 - period];
  for (let i = end + 2 - period; i <= end; i++) value = values[i] * k + value * (1 - k);
  return value;
}

function rsi(values: number[], period: number, end: number): number | null {
  if (end < period) return null;
  let gains = 0, losses = 0;
  for (let i = end - period + 1; i <= end; i++) {
    const delta = values[i] - values[i - 1];
    if (delta > 0) gains += delta; else losses -= delta;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  const rs = gains / Math.max(losses, Number.EPSILON);
  return 100 - 100 / (1 + rs);
}

function atr(candles: VariantCandle[], period: number, end: number): number | null {
  if (end < period) return null;
  let total = 0;
  for (let i = end - period + 1; i <= end; i++) {
    total += Math.max(candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close));
  }
  const value = total / period;
  return positive(value) ? value : null;
}

function highest(candles: VariantCandle[], start: number, end: number): number {
  let value = -Infinity;
  for (let i = start; i <= end; i++) value = Math.max(value, candles[i].high);
  return value;
}
function lowest(candles: VariantCandle[], start: number, end: number): number {
  let value = Infinity;
  for (let i = start; i <= end; i++) value = Math.min(value, candles[i].low);
  return value;
}
function midpoint(candles: VariantCandle[], period: number, end: number): number {
  return (highest(candles, end - period + 1, end) + lowest(candles, end - period + 1, end)) / 2;
}

type IndicatorCache = {
  ema: Map<number, Float64Array>;
  rsi: Map<number, Float64Array>;
  atr: Map<number, Float64Array>;
  highest: Map<number, Float64Array>;
  lowest: Map<number, Float64Array>;
  volumePrefix: Float64Array;
};

function createIndicatorCache(candles: VariantCandle[]): IndicatorCache {
  const volumePrefix = new Float64Array(candles.length + 1);
  for (let i = 0; i < candles.length; i++) volumePrefix[i + 1] = volumePrefix[i] + candles[i].volume;
  return { ema: new Map(), rsi: new Map(), atr: new Map(), highest: new Map(), lowest: new Map(), volumePrefix };
}

function cachedIndicator(
  cache: Map<number, Float64Array>,
  period: number,
  index: number,
  compute: () => number | null,
  capacity: number,
): number | null {
  let values = cache.get(period);
  if (!values) {
    values = new Float64Array(capacity);
    values.fill(Number.NaN);
    cache.set(period, values);
  }
  if (Number.isNaN(values[index])) {
    const value = compute();
    values[index] = value === null ? Number.NaN : value;
  }
  return Number.isNaN(values[index]) ? null : values[index];
}

function cachedEma(cache: IndicatorCache, closes: number[], period: number, index: number): number | null {
  return cachedIndicator(cache.ema, period, index, () => ema(closes, period, index), cache.volumePrefix.length - 1);
}
function cachedRsi(cache: IndicatorCache, closes: number[], period: number, index: number): number | null {
  return cachedIndicator(cache.rsi, period, index, () => rsi(closes, period, index), cache.volumePrefix.length - 1);
}
function cachedAtr(cache: IndicatorCache, candles: VariantCandle[], period: number, index: number): number | null {
  return cachedIndicator(cache.atr, period, index, () => atr(candles, period, index), cache.volumePrefix.length - 1);
}
export function buildRollingExtrema(
  candles: VariantCandle[],
  period: number,
  field: 'high' | 'low',
): Float64Array {
  const output = new Float64Array(candles.length);
  output.fill(Number.NaN);
  // Monotonic index deque: each candle enters and leaves once, so the complete
  // rolling series is O(n), rather than rescanning up to period candles.
  const deque = new Int32Array(candles.length);
  let head = 0;
  let tail = 0;
  for (let index = 0; index < candles.length; index++) {
    const oldestAllowed = index - period + 1;
    while (head < tail && deque[head] < oldestAllowed) head++;
    const value = candles[index][field];
    while (head < tail) {
      const lastValue = candles[deque[tail - 1]][field];
      if (field === 'high' ? lastValue > value : lastValue < value) break;
      tail--;
    }
    deque[tail++] = index;
    if (index >= period - 1) output[index] = candles[deque[head]][field];
  }
  return output;
}

function cachedRollingExtremum(
  cache: Map<number, Float64Array>,
  candles: VariantCandle[],
  period: number,
  end: number,
  field: 'high' | 'low',
): number {
  let values = cache.get(period);
  if (!values) {
    values = buildRollingExtrema(candles, period, field);
    cache.set(period, values);
  }
  return values[end];
}

function cachedHighest(cache: IndicatorCache, candles: VariantCandle[], period: number, end: number): number {
  return cachedRollingExtremum(cache.highest, candles, period, end, 'high');
}
function cachedLowest(cache: IndicatorCache, candles: VariantCandle[], period: number, end: number): number {
  return cachedRollingExtremum(cache.lowest, candles, period, end, 'low');
}

function signal(blueprint: StrategyBlueprint, candles: VariantCandle[], closes: number[], cache: IndicatorCache, index: number): 'LONG' | 'SHORT' | null {
  const p = blueprint.parameters;
  const fast = cachedEma(cache, closes, p.fastPeriod, index);
  const slow = cachedEma(cache, closes, p.slowPeriod, index);
  const strength = cachedRsi(cache, closes, p.rsiPeriod, index);
  const rangeAtr = cachedAtr(cache, candles, 14, index);
  if (fast === null || slow === null || strength === null || rangeAtr === null) return null;
  const current = candles[index];
  const previous = candles[index - 1];
  const priorHigh = cachedHighest(cache, candles, p.slowPeriod, index - 1);
  const priorLow = cachedLowest(cache, candles, p.slowPeriod, index - 1);
  const volumeStart = Math.max(0, index - p.slowPeriod);
  const averageVolume = (cache.volumePrefix[index] - cache.volumePrefix[volumeStart]) / Math.max(1, index - volumeStart);
  const volumeConfirmed = current.volume >= averageVolume * (1 + p.entryThreshold);
  const normalizedDistance = rangeAtr / current.close;

  switch (blueprint.family) {
    case 'trend-following':
      return fast > slow && current.close > fast && strength >= 50 + p.entryThreshold * 20 ? 'LONG'
        : fast < slow && current.close < fast && strength <= 50 - p.entryThreshold * 20 ? 'SHORT' : null;
    case 'momentum-continuation':
      return fast > slow && strength >= 50 + p.entryThreshold * 25 && strength < 85 ? 'LONG'
        : fast < slow && strength <= 50 - p.entryThreshold * 25 && strength > 15 ? 'SHORT' : null;
    case 'mean-reversion':
      return strength <= 30 + p.entryThreshold * 20 && current.close > previous.close ? 'LONG'
        : strength >= 70 - p.entryThreshold * 20 && current.close < previous.close ? 'SHORT' : null;
    case 'volatility-breakout':
      return current.close > priorHigh && volumeConfirmed ? 'LONG'
        : current.close < priorLow && volumeConfirmed ? 'SHORT' : null;
    case 'range-fade': {
      const nearLow = current.low <= priorLow + rangeAtr * p.entryThreshold;
      const nearHigh = current.high >= priorHigh - rangeAtr * p.entryThreshold;
      return nearLow && strength < 45 && current.close > current.open ? 'LONG'
        : nearHigh && strength > 55 && current.close < current.open ? 'SHORT' : null;
    }
    case 'ichimoku-trend': {
      const conversion = (cachedHighest(cache, candles, p.fastPeriod, index) + cachedLowest(cache, candles, p.fastPeriod, index)) / 2;
      const base = (cachedHighest(cache, candles, p.slowPeriod, index) + cachedLowest(cache, candles, p.slowPeriod, index)) / 2;
      return conversion > base && current.close > base && fast > slow ? 'LONG'
        : conversion < base && current.close < base && fast < slow ? 'SHORT' : null;
    }
    case 'donchian-breakout':
      return current.close > priorHigh && volumeConfirmed ? 'LONG'
        : current.close < priorLow && volumeConfirmed ? 'SHORT' : null;
    case 'atr-channel': {
      const upper = fast + rangeAtr * p.volatilityMultiplier;
      const lower = fast - rangeAtr * p.volatilityMultiplier;
      return current.close > upper && normalizedDistance >= p.entryThreshold * .01 ? 'LONG'
        : current.close < lower && normalizedDistance >= p.entryThreshold * .01 ? 'SHORT' : null;
    }
    default:
      return null;
  }
}

function calculateMetrics(trades: Trade[]): VariantMetrics {
  if (!trades.length) return { samples: 0, wins: 0, losses: 0, winRatePct: null, expectancyPct: null,
    profitFactor: null, maxDrawdownPct: null, standardErrorPct: null, expectancyLowerBoundPct: null };
  const returns = trades.map(t => t.netReturnPct);
  const wins = returns.filter(x => x > 0), losses = returns.filter(x => x < 0);
  const mean = returns.reduce((sum, x) => sum + x, 0) / returns.length;
  const variance = returns.length > 1 ? returns.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (returns.length - 1) : 0;
  const standardError = returns.length > 1 ? Math.sqrt(variance / returns.length) : null;
  let equity = 1, peak = 1, drawdown = 0;
  for (const value of returns) {
    equity *= 1 + value / 100;
    peak = Math.max(peak, equity);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - equity) / peak * 100);
  }
  const grossWins = wins.reduce((sum, x) => sum + x, 0);
  const grossLosses = Math.abs(losses.reduce((sum, x) => sum + x, 0));
  return {
    samples: returns.length, wins: wins.length, losses: losses.length,
    winRatePct: Number((wins.length / returns.length * 100).toFixed(4)),
    expectancyPct: Number(mean.toFixed(6)),
    profitFactor: grossLosses > 0 ? Number((grossWins / grossLosses).toFixed(5)) : grossWins > 0 ? null : 0,
    maxDrawdownPct: Number(drawdown.toFixed(5)),
    standardErrorPct: standardError === null ? null : Number(standardError.toFixed(6)),
    expectancyLowerBoundPct: standardError === null ? null : Number((mean - MULTIPLE_TEST_Z * standardError).toFixed(6)),
  };
}

function evaluateBlueprint(input: {
  blueprint: StrategyBlueprint;
  candles: VariantCandle[];
  closes: number[];
  boundaries: { trainEnd: number; validationEnd: number; length: number };
  horizon: number;
  fee: number;
  slippage: number;
  stopAtrMultiple: number;
  minimumSamples: number;
  maximumDrawdownPct: number;
  indicatorCache: IndicatorCache;
  fundingEvents?: HistoricalFundingEvent[];
  fundingCoverage?: FundingCoverage[];
}): VariantWalkForwardRow {
  const { blueprint, candles, closes, boundaries, horizon, fee, slippage, stopAtrMultiple, minimumSamples, maximumDrawdownPct, indicatorCache, fundingEvents, fundingCoverage } = input;
  const auxiliary = blueprint.requiredEvidence.filter(x => x !== 'closed_ohlcv');
  const unsupported = blueprint.executionStatus === 'RESEARCH_ONLY';
  const supportedOhlcvFamilies: StrategyLibraryFamily[] = [
    'trend-following','momentum-continuation','mean-reversion','volatility-breakout',
    'range-fade','ichimoku-trend','donchian-breakout','atr-channel',
  ];
  const hasImplementedSignal = supportedOhlcvFamilies.includes(blueprint.family);
  const missingEvidence = auxiliary.length ? auxiliary : unsupported || !hasImplementedSignal ? ['validated_strategy_implementation'] : [];
  const empty = calculateMetrics([]);
  if (missingEvidence.length) {
    return { strategyId: blueprint.id, family: blueprint.family, parameters: blueprint.parameters,
      status: unsupported ? 'RESEARCH_ONLY' : 'BLOCKED_MISSING_EVIDENCE', missingEvidence,
      train: empty, validation: empty, test: empty, selectionScore: null, researchScore: null, trades: [], fundingCoverageComplete: false, purgedTrainSignals: 0, purgedValidationSignals: 0 };
  }

  const trades: Trade[] = [];
  let nextAllowed = 0;
  let purgedTrainSignals = 0, purgedValidationSignals = 0;
  const warmup = Math.max(40, blueprint.parameters.slowPeriod + 2);
  for (let i = warmup; i < candles.length - horizon - 1; i++) {
    if (i < nextAllowed) continue;
    const split: Split = i < boundaries.trainEnd ? 'TRAIN' : i < boundaries.validationEnd ? 'VALIDATION' : 'TEST';
    const entryIndex = i + 1;
    const boundary = split === 'TRAIN' ? boundaries.trainEnd : split === 'VALIDATION' ? boundaries.validationEnd : boundaries.length;
    const entryLimit = entryIndex + horizon;
    const side = signal(blueprint, candles, closes, indicatorCache, i);
    if (!side) continue;
    if (entryLimit >= boundary) {
      if (split === 'TRAIN') purgedTrainSignals++;
      if (split === 'VALIDATION') purgedValidationSignals++;
      continue;
    }
    const volatility = cachedAtr(indicatorCache, candles, 14, i);
    if (volatility === null) continue;
    const entry = candles[entryIndex].open;
    const stopDistance = volatility * stopAtrMultiple;
    const targetDistance = volatility * blueprint.parameters.volatilityMultiplier;
    const stop = side === 'LONG' ? entry - stopDistance : entry + stopDistance;
    const target = side === 'LONG' ? entry + targetDistance : entry - targetDistance;
    let exit = candles[entryLimit].close;
    let exitIndex = entryLimit;
    for (let j = entryIndex; j <= entryLimit; j++) {
      const bar = candles[j];
      const stopHit = side === 'LONG' ? bar.low <= stop : bar.high >= stop;
      const targetHit = side === 'LONG' ? bar.high >= target : bar.low <= target;
      if (stopHit || targetHit) {
        if (stopHit) exit = side === 'LONG' ? Math.min(stop, bar.open) : Math.max(stop, bar.open);
        else exit = target;
        exitIndex = j;
        break;
      }
    }
    const gross = side === 'LONG' ? (exit - entry) / entry * 100 : (entry - exit) / entry * 100;
    const exitAt = candles[exitIndex].closeTime;
    const fundingCoverageComplete = hasCompleteFundingCoverage(fundingCoverage ?? [], candles[entryIndex].openTime, exitAt);
    const fundingReturnPct = fundingCoverageComplete
      ? calculateTradeFundingReturnPct({ side, entryPrice: entry, entryTime: candles[entryIndex].openTime,
          exitTime: exitAt, events: fundingEvents ?? [] })
      : null;
    const net = gross - 2 * (fee + slippage) / 100 + (fundingReturnPct ?? 0);
    if (!finite(net) || net <= -100) continue;
    trades.push({ split, signalAt: candles[i].closeTime, entryAt: candles[entryIndex].openTime,
      exitAt, side, netReturnPct: Number(net.toFixed(6)), entryPrice: entry,
      fundingReturnPct, fundingCoverageComplete });
    nextAllowed = exitIndex + 1;
  }
  const train = calculateMetrics(trades.filter(t => t.split === 'TRAIN'));
  const validation = calculateMetrics(trades.filter(t => t.split === 'VALIDATION'));
  const test = calculateMetrics(trades.filter(t => t.split === 'TEST'));
  const profitFactorEligible = validation.profitFactor === null ? validation.wins > 0 : validation.profitFactor > 1;
  const profitFactorScore = validation.profitFactor === null ? 3 : Math.min(3, validation.profitFactor ?? 0);
  const fundingCoverageComplete = trades.length > 0 && trades.every(trade => trade.fundingCoverageComplete);
  const eligible = fundingCoverageComplete && validation.samples >= minimumSamples &&
    (validation.expectancyPct ?? -Infinity) > 0 &&
    profitFactorEligible &&
    (validation.maxDrawdownPct ?? Infinity) <= maximumDrawdownPct &&
    (validation.expectancyLowerBoundPct ?? -Infinity) > 0;
  const shrinkage = Math.min(.4, validation.samples / (validation.samples + 30));
  const score = eligible ? Number((((validation.expectancyLowerBoundPct ?? 0) * 8 +
    profitFactorScore * 2 -
    (validation.maxDrawdownPct ?? 0) * .35) * shrinkage).toFixed(5)) : null;
  const researchQualified = eligible && score !== null && score > 0;
  return { strategyId: blueprint.id, family: blueprint.family, parameters: blueprint.parameters,
    status: researchQualified ? 'RESEARCH_ONLY' : 'INSUFFICIENT_VALIDATION',
    missingEvidence: fundingCoverageComplete ? [] : ['complete_historical_funding_coverage'], train, validation, test,
    selectionScore: null, researchScore: researchQualified ? score : null, trades, fundingCoverageComplete,
    purgedTrainSignals, purgedValidationSignals };
}

/**
 * Prevent the 32 parameter variants in one archetype from masquerading as
 * independent strategy confirmations. Only one validation-qualified leader
 * per family is exposed; TEST metrics are deliberately ignored.
 */
export function rankVariantFamilyLeaders(results: VariantWalkForwardRow[]): VariantWalkForwardRow[] {
  const leaders = new Map<StrategyLibraryFamily, VariantWalkForwardRow>();
  for (const row of results) {
    if (row.researchScore === null || !Number.isFinite(row.researchScore) ||
        !row.fundingCoverageComplete || row.status !== 'RESEARCH_ONLY') continue;
    const previous = leaders.get(row.family);
    if (!previous || (row.researchScore ?? -Infinity) > (previous.researchScore ?? -Infinity) ||
        (row.researchScore === previous.researchScore && row.strategyId.localeCompare(previous.strategyId) < 0)) {
      leaders.set(row.family, row);
    }
  }
  return [...leaders.values()].sort((a, b) =>
    (b.researchScore ?? -Infinity) - (a.researchScore ?? -Infinity) || a.family.localeCompare(b.family));
}

export type MultiWindowFamilyRobustness = {
  family: StrategyLibraryFamily;
  qualifiedWindows: number;
  medianResearchScore: number;
  strategyIds: string[];
};

export type MultiWindowWalkForwardReport = {
  version: 'dro-multi-window-walk-forward-v1';
  generatedAt: number;
  policy: {
    windowSizeCandles: number;
    windowCount: number;
    windowsAreDisjoint: true;
    aggregationUsesValidationOnly: true;
    minimumQualifiedWindows: number;
    testSetReportingOnly: true;
    selected: null;
  };
  windows: {
    windowIndex: number;
    startTime: number;
    endTime: number;
    datasetFingerprint: string;
    splitId: string;
    researchLeaderId: string | null;
    qualifiedFamilyCount: number;
    report: VariantWalkForwardReport;
  }[];
  robustFamilies: MultiWindowFamilyRobustness[];
  warnings: string[];
};

/**
 * Evaluate fixed, non-overlapping chronological data windows independently.
 * A family is called robust only when it has a validation-qualified leader
 * in at least two distinct windows. TEST metrics are never aggregated.
 *
 * This is a research diagnostic; it does not select or enable a live strategy.
 */
export function runStrategyVariantMultiWindowResearch(input: {
  candles: VariantCandle[];
  config: VariantWalkForwardConfig;
  now?: number;
  windowSizeCandles?: number;
  maximumWindows?: number;
  minimumQualifiedWindows?: number;
}): MultiWindowWalkForwardReport {
  const { candles, config } = input;
  const now = input.now ?? Date.now();
  const windowSize = input.windowSizeCandles ?? 600;
  const maximumWindows = input.maximumWindows ?? 4;
  const minimumQualifiedWindows = input.minimumQualifiedWindows ?? 2;
  if (!Number.isSafeInteger(windowSize) || windowSize < 180 || windowSize > 20_000 ||
      !Number.isSafeInteger(maximumWindows) || maximumWindows < 2 || maximumWindows > 10 ||
      !Number.isSafeInteger(minimumQualifiedWindows) || minimumQualifiedWindows < 2 ||
      minimumQualifiedWindows > maximumWindows) {
    throw new Error('Multi-window size or qualification policy is invalid.');
  }
  if (candles.length < windowSize * 2) {
    throw new Error('At least two complete, disjoint research windows are required.');
  }
  const availableWindows = Math.floor(candles.length / windowSize);
  const windowCount = Math.min(availableWindows, maximumWindows);
  const firstIndex = candles.length - windowCount * windowSize;
  const windows: MultiWindowWalkForwardReport['windows'] = [];
  const familyScores = new Map<StrategyLibraryFamily, { scores: number[]; strategyIds: string[] }>();

  for (let windowIndex = 0; windowIndex < windowCount; windowIndex++) {
    const start = firstIndex + windowIndex * windowSize;
    const windowCandles = candles.slice(start, start + windowSize);
    const windowSourceId = `${config.sourceId.trim()}:mw:${windowIndex}:${windowCandles[0].openTime}`;
    const report = runStrategyVariantWalkForward({
      candles: windowCandles,
      config: { ...config, sourceId: windowSourceId },
      now,
    });
    const leaders = report.familyLeaders;
    windows.push({
      windowIndex,
      startTime: windowCandles[0].openTime,
      endTime: windowCandles[windowCandles.length - 1].closeTime,
      datasetFingerprint: report.source.datasetFingerprint,
      splitId: report.source.splitId,
      researchLeaderId: report.researchLeader?.strategyId ?? null,
      qualifiedFamilyCount: leaders.length,
      report,
    });
    for (const leader of leaders) {
      if (leader.researchScore === null || !Number.isFinite(leader.researchScore)) continue;
      const entry = familyScores.get(leader.family) ?? { scores: [], strategyIds: [] };
      entry.scores.push(leader.researchScore);
      entry.strategyIds.push(leader.strategyId);
      familyScores.set(leader.family, entry);
    }
  }

  const robustFamilies = [...familyScores.entries()]
    .filter(([, value]) => value.scores.length >= minimumQualifiedWindows)
    .map(([family, value]) => {
      const sorted = [...value.scores].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median = sorted.length % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;
      return {
        family,
        qualifiedWindows: value.scores.length,
        medianResearchScore: Number(median.toFixed(5)),
        strategyIds: [...value.strategyIds],
      };
    })
    .sort((a, b) => b.qualifiedWindows - a.qualifiedWindows ||
      b.medianResearchScore - a.medianResearchScore || a.family.localeCompare(b.family));

  return {
    version: 'dro-multi-window-walk-forward-v1',
    generatedAt: now,
    policy: {
      windowSizeCandles: windowSize,
      windowCount,
      windowsAreDisjoint: true,
      aggregationUsesValidationOnly: true,
      minimumQualifiedWindows,
      testSetReportingOnly: true,
      selected: null,
    },
    windows,
    robustFamilies,
    warnings: [
      'Each window uses a separate immutable dataset fingerprint and split identity.',
      'Windows use disjoint candle ranges; no candle is counted in two window reports.',
      'Only validation-qualified family leaders contribute to robustness aggregation.',
      'A family must qualify in multiple windows; parameter variants within a family are not counted as separate confirmations.',
      'TEST partitions remain reporting-only and are excluded from all cross-window aggregation.',
      'Non-overlapping windows represent distinct historical periods, not statistically independent market outcomes.',
      'All window reports are research diagnostics; selected remains null and no exchange orders are submitted.',
    ],
  };
}

export function runStrategyVariantWalkForward(input: {
  candles: VariantCandle[];
  config: VariantWalkForwardConfig;
  now?: number;
}): VariantWalkForwardReport {
  const { candles, config } = input;
  const now = input.now ?? Date.now();
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('Evaluation clock must be a positive safe integer timestamp.');
  validateCandles(candles, now);
  if(!config.interval||!/^\d+(m|h|d|w|M)$/.test(config.interval))throw new Error('Unsupported or malformed evaluation timeframe.');
  for(let i=0;i<candles.length;i++){
    const expectedClose=expectedCandleCloseTime(candles[i].openTime,config.interval);
    if(expectedClose===null||candles[i].closeTime!==expectedClose)throw new Error(`Candle timeframe boundary mismatch at index ${i}.`);
  }
  if (!config.sourceId?.trim() || !/^[A-Z0-9]{2,30}$/.test(config.symbol.toUpperCase()) || !config.interval.trim()) {
    throw new Error('A valid source identity, symbol and interval are required.');
  }
  const fee = config.feeBpsPerSide ?? 5;
  const slippage = config.slippageBpsPerSide ?? 2;
  const horizon = config.horizonBars ?? 12;
  const stopAtrMultiple = config.stopAtrMultiple ?? 1.5;
  const minimumSamples = config.minimumValidationSamples ?? 30;
  const maximumDrawdownPct = config.maximumDrawdownPct ?? 20;
  if (![fee, slippage, stopAtrMultiple, maximumDrawdownPct].every(finite) ||
      fee < 0 || slippage < 0 || fee > 1000 || slippage > 1000 ||
      stopAtrMultiple < .1 || stopAtrMultiple > 20 || maximumDrawdownPct <= 0 || maximumDrawdownPct > 100) {
    throw new Error('Execution cost or risk limits are invalid.');
  }
  if (!Number.isSafeInteger(horizon) || horizon < 2 || horizon > 100 ||
      !Number.isSafeInteger(minimumSamples) || minimumSamples < 30 || minimumSamples > 10000) {
    throw new Error('Horizon or validation sample policy is invalid.');
  }
  const ratios = { train: config.trainRatio ?? .6, validation: config.validationRatio ?? .2, test: config.testRatio ?? .2 };
  if (Object.values(ratios).some(x => !finite(x) || x <= 0) ||
      Math.abs(ratios.train + ratios.validation + ratios.test - 1) > 1e-9) {
    throw new Error('Walk-forward partition ratios must be positive and sum to one.');
  }
  const datasetFingerprint = createHash('sha256').update(JSON.stringify({
    sourceId: config.sourceId.trim(),
    symbol: config.symbol.toUpperCase(),
    interval: config.interval,
    candles: candles.map(candle => [
      candle.openTime, candle.closeTime, candle.open, candle.high,
      candle.low, candle.close, candle.volume,
    ]),
  })).digest('hex');
  // A split identity is immutable for a specific dataset and partition policy.
  // Any appended/revised candle creates a new identity and cannot silently
  // reuse validation outcomes from an earlier, shifting dataset window.
  const splitId = createHash('sha256').update(JSON.stringify({
    datasetFingerprint,
    trainRatio: ratios.train,
    validationRatio: ratios.validation,
    testRatio: ratios.test,
    horizonBars: horizon,
  })).digest('hex');
  const trainEnd = Math.floor(candles.length * ratios.train);
  const validationEnd = Math.floor(candles.length * (ratios.train + ratios.validation));
  if (trainEnd < 60 || validationEnd - trainEnd < 30 || candles.length - validationEnd < horizon + 2) {
    throw new Error('Not enough candles for the requested purged train, validation and holdout test partitions.');
  }
  const boundaries = { trainEnd, validationEnd, length: candles.length };
  // Share the immutable close-price projection across all 512 variants. Building
  // it inside evaluateBlueprint duplicated O(candles × variants) allocations.
  const closes = candles.map(candle => candle.close);
  // Run-scoped cache: shared across variants, discarded after this evaluation,
  // and never reused across symbols, windows, or revised candle datasets.
  const indicatorCache = createIndicatorCache(candles);
  const results = DRO_STRATEGY_LIBRARY.map(blueprint => evaluateBlueprint({
    blueprint, candles, closes, indicatorCache, boundaries, horizon, fee, slippage, stopAtrMultiple, minimumSamples, maximumDrawdownPct,
    fundingEvents: config.fundingEvents ?? [], fundingCoverage: config.fundingCoverage ?? [],
  }));
  const researchRanked = results.filter(row => row.researchScore !== null)
    .sort((a,b) => (b.researchScore ?? -Infinity) - (a.researchScore ?? -Infinity) || a.strategyId.localeCompare(b.strategyId));
  const researchLeader = researchRanked[0] ?? null;
  return {
    version: 'dro-variant-walk-forward-v1', generatedAt: now,
    source: { sourceId: config.sourceId.trim(), symbol: config.symbol.toUpperCase(), interval: config.interval, candleCount: candles.length, datasetFingerprint, splitId },
    partitions: {
      trainCandles: trainEnd, validationCandles: validationEnd - trainEnd, testCandles: candles.length - validationEnd,
      purgedTrainSignals: results.reduce((sum,row) => sum + row.purgedTrainSignals, 0),
      purgedValidationSignals: results.reduce((sum,row) => sum + row.purgedValidationSignals, 0),
    },
    execution: { entry: 'NEXT_CANDLE_OPEN', ambiguousIntrabar: 'STOP_FIRST', horizonBars: horizon,
      feeBpsPerSide: fee, slippageBpsPerSide: slippage, stopAtrMultiple },
    policy: { totalVariants: DRO_STRATEGY_LIBRARY.length, distinctFamilies: new Set(DRO_STRATEGY_LIBRARY.map(row => row.family)).size, familyAdjustedRanking: true, validationOnlySelection: true, testSetReportingOnly: true,
      minimumValidationSamples: minimumSamples, maximumDrawdownPct, confidenceZScore: MULTIPLE_TEST_Z,
      multipleComparisonCorrection: 'BONFERRONI_512_VARIANTS' },
    status: results.some(row => row.trades.length > 0 && !row.fundingCoverageComplete) ? 'FUNDING_COVERAGE_INCOMPLETE' : 'NO_VALIDATED_VARIANT',
    funding: {
      eventsLoaded: config.fundingEvents?.length ?? 0,
      coveredTradeCount: results.reduce((sum, row) => sum + row.trades.filter(trade => trade.fundingCoverageComplete).length, 0),
      uncoveredTradeCount: results.reduce((sum, row) => sum + row.trades.filter(trade => !trade.fundingCoverageComplete).length, 0),
      coverageComplete: results.some(row => row.trades.length > 0) && results.filter(row => row.trades.length > 0).every(row => row.fundingCoverageComplete),
    },
    selected: null,
    researchLeader,
    familyLeaders: rankVariantFamilyLeaders(results),
    results: [...researchRanked, ...results.filter(x => x.researchScore === null).sort((a,b) => a.strategyId.localeCompare(b.strategyId))],
    warnings: [
      'TRAIN metrics are diagnostic only; VALIDATION alone determines selection.',
      'TEST metrics are reporting-only and never affect ranking.',
      'Auxiliary-data strategies are blocked because this OHLCV-only evaluator does not ingest their required evidence.',
      'Three newly implemented OHLCV archetypes are still marked research-only until independently reviewed and promoted.',
      'Funding cash flows use (entry, exit] event timing and recorded mark prices. Uncovered trades show provisional pre-funding returns but are disqualified from research ranking.',
      'Final strategy selection remains disabled pending independent TEST review and production governance gates.',
      'The research leader is a validation-only diagnostic, not a best-strategy recommendation or trade signal.',
      'This is offline research only and does not submit exchange orders.',
    ],
  };
}
