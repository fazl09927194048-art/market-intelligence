import {
  loadStoredHistoricalFuturesOpenInterest,
  hasCompleteOpenInterestCoverage,
} from '../historical-futures-open-interest';
import {
  loadStoredHistoricalFuturesFunding,
  hasCompleteFundingCoverage,
} from '../historical-futures-funding';
import { loadStoredHistoricalLiquidationEvents } from '../historical-futures-liquidations';
import { loadStoredLiquidationCollectorHealth } from '../dro-liquidation-collector-health';
import { loadStoredHistoricalFuturesCandles, type HistoricalFuturesCandle } from '../historical-futures-data';
import { analyzeDerivativesPressure, type DerivativesPressureReport } from './derivatives-pressure-analyzer';

const FIVE_MINUTES = 5 * 60_000;
const ANALYSIS_WINDOW = 20 * 60_000;
const FUNDING_WINDOW = 24 * 60 * 60_000;
const LIQUIDATION_WINDOW = 30 * 60_000;

export type SynchronizedCandleFlow = {
  priceChangePct: number;
  takerBuySellRatio: number;
  firstOpenTime: number;
  lastCloseTime: number;
  candlesUsed: number;
};

/** Derives price and taker flow from the same three contiguous, fully closed 5m Futures candles. */
export function deriveSynchronizedCandleFlow(
  candles: HistoricalFuturesCandle[],
  now = Date.now(),
): SynchronizedCandleFlow | null {
  if (!Number.isSafeInteger(now) || now < 0 || candles.length < 3) return null;
  const recent = candles.slice(-3);
  for (let i = 0; i < recent.length; i++) {
    const candle = recent[i];
    if (![candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close,
      candle.volume, candle.quoteVolume, candle.trades, candle.takerBuyBaseVolume,
      candle.takerBuyQuoteVolume].every(Number.isFinite) ||
      !Number.isSafeInteger(candle.openTime) || !Number.isSafeInteger(candle.closeTime) ||
      !Number.isSafeInteger(candle.trades) || candle.openTime % FIVE_MINUTES !== 0 ||
      candle.open <= 0 || candle.close <= 0 || candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low ||
      candle.volume < 0 || candle.quoteVolume <= 0 || candle.trades < 0 ||
      candle.takerBuyBaseVolume < 0 || candle.takerBuyBaseVolume > candle.volume + 1e-10 ||
      candle.takerBuyQuoteVolume < 0 || candle.takerBuyQuoteVolume > candle.quoteVolume + 1e-8 ||
      candle.closeTime >= now || candle.closeTime !== candle.openTime + FIVE_MINUTES - 1 ||
      (i > 0 && candle.openTime - recent[i - 1].openTime !== FIVE_MINUTES)) return null;
  }
  const first = recent[0];
  const last = recent[2];
  if (now - last.closeTime < 0 || now - last.closeTime > 2 * FIVE_MINUTES) return null;
  const buyQuote = recent.reduce((sum, candle) => sum + candle.takerBuyQuoteVolume, 0);
  const totalQuote = recent.reduce((sum, candle) => sum + candle.quoteVolume, 0);
  const sellQuote = totalQuote - buyQuote;
  if (!Number.isFinite(buyQuote) || !Number.isFinite(sellQuote) || sellQuote <= 0) return null;
  const priceChangePct = ((last.close - first.open) / first.open) * 100;
  const takerBuySellRatio = buyQuote / sellQuote;
  if (!Number.isFinite(priceChangePct) || !Number.isFinite(takerBuySellRatio) || takerBuySellRatio <= 0) return null;
  return {
    priceChangePct,
    takerBuySellRatio,
    firstOpenTime: first.openTime,
    lastCloseTime: last.closeTime,
    candlesUsed: recent.length,
  };
}

export type DerivativesPressureSnapshot = {
  generatedAt: number;
  report: DerivativesPressureReport;
  sourceHealth: {
    database: 'AVAILABLE' | 'UNAVAILABLE';
    openInterest: 'COVERED' | 'INCOMPLETE' | 'UNAVAILABLE';
    funding: 'COVERED' | 'INCOMPLETE' | 'UNAVAILABLE';
    liquidationStream: 'HEALTHY' | 'UNHEALTHY' | 'UNAVAILABLE';
    synchronizedPriceAndTakerFlow: 'HEALTHY' | 'STALE_OR_INCOMPLETE' | 'UNAVAILABLE';
  };
  coverage: {
    openInterest: { requestedStart: number; requestedEnd: number; points: number; receiptCoverageComplete: boolean };
    funding: { requestedStart: number; requestedEnd: number; events: number; receiptCoverageComplete: boolean };
    liquidations: { requestedStart: number; requestedEnd: number; observedEvents: number; completeHistoricalCoverage: false };
    candles: SynchronizedCandleFlow | null;
  };
  warnings: string[];
  evidenceObservations: { openInterestAt: number | null; fundingAt: number | null; liquidationAt: number | null; collectorHeartbeatAt: number | null };
  liveOrdersCreated: false;
};

/**
 * Loads only persisted evidence. Missing archive receipts, stale candles or an
 * unhealthy per-symbol collector are converted to missing inputs so the analyzer
 * cannot return a setup candidate. This service never submits exchange orders.
 */
export async function buildDerivativesPressureSnapshot(input: {
  symbol: string;
  now?: number;
}): Promise<DerivativesPressureSnapshot> {
  const symbol = input.symbol.trim().toUpperCase();
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !Number.isSafeInteger(now) || now < 0) {
    throw new Error('Invalid derivatives pressure snapshot request.');
  }
  const oiStart = now - ANALYSIS_WINDOW;
  const fundingStart = now - FUNDING_WINDOW;
  const liquidationStart = now - LIQUIDATION_WINDOW;
  const endTime = now - 1;

  const [oi, funding, liquidations, collector, candles] = await Promise.all([
    loadStoredHistoricalFuturesOpenInterest({
      symbol, period: '5m', startTime: oiStart, endTime,
    }),
    loadStoredHistoricalFuturesFunding({
      symbol, startTime: fundingStart, endTime,
    }),
    loadStoredHistoricalLiquidationEvents({
      symbol, startTime: liquidationStart, endTime, limit: 5_000,
    }),
    loadStoredLiquidationCollectorHealth({ symbol, now }),
    loadStoredHistoricalFuturesCandles({ symbol, interval: '5m', limit: 120, now }),
  ]);

  const oiCovered = oi.configured && hasCompleteOpenInterestCoverage(oi.coverage, oiStart, endTime, '5m');
  const fundingCovered = funding.configured && hasCompleteFundingCoverage(funding.coverage, fundingStart, endTime);
  const candleFlow = candles.configured ? deriveSynchronizedCandleFlow(candles.candles, now) : null;
  const collectorHealthy = collector.configured && collector.healthy;

  const report = analyzeDerivativesPressure({
    symbol,
    now,
    openInterest: oiCovered ? oi.points : [],
    funding: fundingCovered ? funding.events : [],
    liquidations: liquidations.configured ? liquidations.events : [],
    collector: {
      connected: collectorHealthy,
      lastHeartbeatAt: collector.lastHeartbeatAt ?? -1,
      lastEventAt: collector.lastEventAt,
      queueDepth: collector.queueDepth ?? 20_000,
      receivedEvents: collector.receivedEvents,
    },
    priceChangePct: candleFlow?.priceChangePct ?? null,
    takerBuySellRatio: candleFlow?.takerBuySellRatio ?? null,
  });

  const warnings = [
    ...(!oi.configured ? ['Open-interest database is unavailable.'] :
      !oiCovered ? ['Open-interest ingestion receipts do not cover the full requested analysis window.'] : []),
    ...(!funding.configured ? ['Funding database is unavailable.'] :
      !fundingCovered ? ['Funding ingestion receipts do not cover the full 24-hour window.'] : []),
    ...(!liquidations.configured ? ['Liquidation archive is unavailable.'] :
      ['Liquidation stream snapshots are not complete historical coverage.']),
    ...collector.warnings,
    ...(!candles.configured ? ['Stored Futures candle database is unavailable.'] :
      !candleFlow ? ['Three fresh, contiguous, fully closed 5m candles with valid taker volume are required.'] : []),
  ];

  return {
    generatedAt: now,
    report,
    sourceHealth: {
      database: oi.configured && funding.configured && liquidations.configured && candles.configured
        ? 'AVAILABLE' : 'UNAVAILABLE',
      openInterest: !oi.configured ? 'UNAVAILABLE' : oiCovered ? 'COVERED' : 'INCOMPLETE',
      funding: !funding.configured ? 'UNAVAILABLE' : fundingCovered ? 'COVERED' : 'INCOMPLETE',
      liquidationStream: !liquidations.configured || !collector.configured ? 'UNAVAILABLE' :
        collectorHealthy ? 'HEALTHY' : 'UNHEALTHY',
      synchronizedPriceAndTakerFlow: !candles.configured ? 'UNAVAILABLE' :
        candleFlow ? 'HEALTHY' : 'STALE_OR_INCOMPLETE',
    },
    coverage: {
      openInterest: { requestedStart: oiStart, requestedEnd: endTime, points: oi.points.length, receiptCoverageComplete: oiCovered },
      funding: { requestedStart: fundingStart, requestedEnd: endTime, events: funding.events.length, receiptCoverageComplete: fundingCovered },
      liquidations: {
        requestedStart: liquidationStart, requestedEnd: endTime,
        observedEvents: liquidations.events.length, completeHistoricalCoverage: false,
      },
      candles: candleFlow,
    },
    warnings: [...new Set(warnings)],
    evidenceObservations: {
      openInterestAt: oiCovered && oi.points.length >= 2 ? Math.max(...oi.points.map(point => point.timestamp)) : null,
      fundingAt: fundingCovered && funding.events.length ? Math.max(...funding.events.map(event => event.fundingTime)) : null,
      liquidationAt: liquidations.configured && collectorHealthy && liquidations.events.length
        ? Math.max(...liquidations.events.map(event => event.tradeTime)) : null,
      collectorHeartbeatAt: collectorHealthy ? collector.lastHeartbeatAt : null,
    },
    liveOrdersCreated: false,
  };
}
