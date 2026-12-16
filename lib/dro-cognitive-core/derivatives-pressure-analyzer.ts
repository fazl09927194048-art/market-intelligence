import type { HistoricalFundingEvent } from '../historical-futures-funding';
import type { HistoricalOpenInterestPoint } from '../historical-futures-open-interest';
import type { HistoricalLiquidationEvent } from '../historical-futures-liquidations';

export type DerivativesSide = 'LONG' | 'SHORT' | 'NEUTRAL';
export type DerivativesPressureInput = {
  symbol: string;
  now?: number;
  openInterest: HistoricalOpenInterestPoint[];
  funding: HistoricalFundingEvent[];
  liquidations: HistoricalLiquidationEvent[];
  collector: {
    connected: boolean;
    lastHeartbeatAt: number;
    lastEventAt: number | null;
    queueDepth: number;
    receivedEvents: number;
  };
  priceChangePct?: number | null;
  takerBuySellRatio?: number | null;
};
export type DerivativesPressureReport = {
  version: 'dro-derivatives-pressure-v1';
  symbol: string;
  status: 'CONTEXT_ONLY' | 'SETUP_CANDIDATE' | 'NO_TRADE';
  bias: DerivativesSide;
  pressureScore: number;
  evidenceQuality: 'LOW' | 'MODERATE' | 'HIGH';
  pressureScoreIsHeuristic: true;
  confidenceIsWinProbability: false;
  metrics: {
    openInterestChangePct: number | null;
    fundingRate: number | null;
    fundingPercent: number | null;
    longLiquidationNotional: number;
    shortLiquidationNotional: number;
    liquidationImbalance: number | null;
    priceChangePct: number | null;
    takerBuySellRatio: number | null;
  };
  evidence: string[];
  warnings: string[];
  missingEvidence: string[];
  decision: {
    directionalApproval: false;
    liveOrdersCreated: false;
    requiredConfirmations: string[];
  };
};

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const OPEN_INTEREST_MAX_AGE_MS = 10 * 60_000;
const FUNDING_MAX_AGE_MS = 9 * 60 * 60_000;

/**
 * Deterministic derivatives context analyzer. It is not a trade executor or
 * probability model. Binance forceOrder is throttled, so liquidation notional
 * is a lower-bound snapshot and absence of events is never interpreted as zero.
 */
export function analyzeDerivativesPressure(input: DerivativesPressureInput): DerivativesPressureReport {
  const symbol = input.symbol.trim().toUpperCase();
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !Number.isSafeInteger(now) || now < 0) {
    throw new Error('Invalid derivatives pressure analysis symbol or clock.');
  }
  const warnings: string[] = [];
  const evidence: string[] = [];
  const missingEvidence: string[] = [];
  const matchingOi = input.openInterest
    .filter(x => x.symbol === symbol && x.period === '5m' && Number.isSafeInteger(x.timestamp) &&
      finite(x.sumOpenInterest) && x.sumOpenInterest > 0 && finite(x.sumOpenInterestValue) && x.sumOpenInterestValue > 0 &&
      x.timestamp <= now && now - x.timestamp <= 20 * 60_000)
    .sort((a, b) => a.timestamp - b.timestamp);
  let openInterestChangePct: number | null = null;
  if (matchingOi.length >= 2) {
    const first = matchingOi[0];
    const last = matchingOi[matchingOi.length - 1];
    if (last.timestamp > first.timestamp && last.timestamp - first.timestamp <= 15 * 60_000 &&
        now - last.timestamp <= OPEN_INTEREST_MAX_AGE_MS && last.sumOpenInterest > 0) {
      openInterestChangePct = ((last.sumOpenInterest - first.sumOpenInterest) / first.sumOpenInterest) * 100;
      evidence.push('Open interest changed ' + openInterestChangePct.toFixed(2) + '% across the available recent 5m samples.');
    }
  }
  if (openInterestChangePct === null) missingEvidence.push('At least two ordered 5m open-interest observations, with the latest no older than 10 minutes.');

  const matchingFunding = input.funding
    .filter(x => x.symbol === symbol && Number.isSafeInteger(x.fundingTime) && finite(x.fundingRate) &&
      finite(x.markPrice) && x.markPrice > 0 && x.fundingTime <= now && now - x.fundingTime <= FUNDING_MAX_AGE_MS)
    .sort((a, b) => a.fundingTime - b.fundingTime);
  const latestFunding = matchingFunding[matchingFunding.length - 1] ?? null;
  const fundingRate = latestFunding?.fundingRate ?? null;
  if (fundingRate === null) missingEvidence.push('A validated Futures funding observation no older than 9 hours.');
  else evidence.push('Latest funding rate is ' + (fundingRate * 100).toFixed(4) + '%; this is a crowding input, not a directional trigger.');

  const collectorFresh = input.collector.connected &&
    Number.isSafeInteger(input.collector.lastHeartbeatAt) &&
    now - input.collector.lastHeartbeatAt >= 0 && now - input.collector.lastHeartbeatAt <= 90_000 &&
    Number.isSafeInteger(input.collector.queueDepth) && input.collector.queueDepth >= 0 && input.collector.queueDepth < 15_000 &&
    Number.isSafeInteger(input.collector.receivedEvents) && input.collector.receivedEvents >= 0;
  if (!collectorFresh) {
    missingEvidence.push('A connected collector with a fresh heartbeat and a controlled queue.');
    warnings.push('Liquidation collector health is stale, disconnected or backlogged.');
  }
  const matchingLiquidations = input.liquidations.filter(x => x.symbol === symbol &&
    Number.isSafeInteger(x.tradeTime) && x.tradeTime <= now && now - x.tradeTime <= 30 * 60_000 &&
    (x.liquidationSide === 'LONG' || x.liquidationSide === 'SHORT') &&
    finite(x.lastFillNotional) && x.lastFillNotional > 0);
  let longLiquidationNotional = 0;
  let shortLiquidationNotional = 0;
  for (const event of matchingLiquidations) {
    if (event.liquidationSide === 'LONG') longLiquidationNotional += event.lastFillNotional;
    else if (event.liquidationSide === 'SHORT') shortLiquidationNotional += event.lastFillNotional;
  }
  const liquidationTotal = longLiquidationNotional + shortLiquidationNotional;
  const liquidationImbalance = liquidationTotal > 0
    ? (shortLiquidationNotional - longLiquidationNotional) / liquidationTotal : null;
  const lastEventFresh = Number.isSafeInteger(input.collector.lastEventAt) && input.collector.lastEventAt !== null &&
    input.collector.lastEventAt <= now && now - input.collector.lastEventAt <= 30 * 60_000;
  if (!collectorFresh || !lastEventFresh || liquidationTotal <= 0) {
    warnings.push('Liquidation observations are incomplete snapshots; missing events cannot be interpreted as zero liquidation activity.');
    missingEvidence.push('Recent liquidation snapshots for this symbol; no-event windows are not proof of no liquidations.');
  } else {
    evidence.push('Observed liquidation snapshots: long-side ' + longLiquidationNotional.toFixed(2) +
      ' and short-side ' + shortLiquidationNotional.toFixed(2) + ' quote-notional units.');
  }

  const priceChangePct = finite(input.priceChangePct) ? input.priceChangePct : null;
  const takerBuySellRatio = finite(input.takerBuySellRatio) && input.takerBuySellRatio > 0
    ? input.takerBuySellRatio : null;
  if (priceChangePct === null) missingEvidence.push('Synchronized price change over the same analysis window.');
  if (takerBuySellRatio === null) missingEvidence.push('Synchronized taker buy/sell flow ratio.');

  const oiRising = openInterestChangePct !== null && openInterestChangePct >= 0.5;
  const oiFalling = openInterestChangePct !== null && openInterestChangePct <= -0.5;
  const crowdedLong = fundingRate !== null && fundingRate >= 0.0005;
  const crowdedShort = fundingRate !== null && fundingRate <= -0.0005;
  const longSweep = liquidationImbalance !== null && liquidationImbalance <= -0.35;
  const shortSweep = liquidationImbalance !== null && liquidationImbalance >= 0.35;
  let bias: DerivativesSide = 'NEUTRAL';
  let pressureScore = 0;
  const requiredConfirmations = [
    'Synchronized multi-timeframe price structure and candle-close confirmation.',
    'Order-book depth, spread and trade-flow persistence check.',
    'Independent market-data source agreement and source-freshness validation.',
    'Risk engine validation of stop distance, liquidity, fees, slippage and exposure.',
  ];

  if (oiRising && crowdedLong && longSweep && priceChangePct !== null && priceChangePct > 0 &&
      takerBuySellRatio !== null && takerBuySellRatio > 1.05) {
    bias = 'LONG';
    pressureScore = 72;
    evidence.push('Potential post-long-liquidation flush recovery: OI expansion, positive funding, observed long liquidations and positive price/taker flow alignment.');
  } else if (oiRising && crowdedShort && shortSweep && priceChangePct !== null && priceChangePct < 0 &&
      takerBuySellRatio !== null && takerBuySellRatio < 0.95) {
    bias = 'SHORT';
    pressureScore = 72;
    evidence.push('Potential post-short-liquidation squeeze-fade: OI expansion, negative funding, observed short liquidations and negative price/taker flow alignment.');
  } else if (oiFalling && (longSweep || shortSweep)) {
    pressureScore = 35;
    warnings.push('Open interest contraction during liquidation pressure can indicate position closure; no directional continuation is inferred.');
  } else {
    warnings.push('Derivatives inputs do not form a complete, aligned squeeze setup.');
  }

  if (missingEvidence.length) {
    bias = 'NEUTRAL';
    pressureScore = Math.min(pressureScore, 25);
  }
  const status = missingEvidence.length ? 'NO_TRADE' : bias === 'NEUTRAL' ? 'CONTEXT_ONLY' : 'SETUP_CANDIDATE';
  if (status === 'SETUP_CANDIDATE') warnings.push('Candidate is research context only; it is not an approved trade or calibrated win probability.');
  const evidenceQuality = missingEvidence.length ? 'LOW' : status === 'SETUP_CANDIDATE' ? 'MODERATE' : 'HIGH';

  return {
    version: 'dro-derivatives-pressure-v1',
    symbol,
    status,
    bias,
    pressureScore: clamp(Math.round(pressureScore), 0, 100),
    evidenceQuality,
    pressureScoreIsHeuristic: true,
    confidenceIsWinProbability: false,
    metrics: {
      openInterestChangePct,
      fundingRate,
      fundingPercent: fundingRate === null ? null : fundingRate * 100,
      longLiquidationNotional: Number(longLiquidationNotional.toFixed(8)),
      shortLiquidationNotional: Number(shortLiquidationNotional.toFixed(8)),
      liquidationImbalance,
      priceChangePct,
      takerBuySellRatio,
    },
    evidence,
    warnings,
    missingEvidence: [...new Set(missingEvidence)],
    decision: {
      directionalApproval: false,
      liveOrdersCreated: false,
      requiredConfirmations,
    },
  };
}
