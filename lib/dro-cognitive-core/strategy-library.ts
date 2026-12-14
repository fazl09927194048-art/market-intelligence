/**
 * DRO Strategy Intelligence Library.
 *
 * 512 deterministic, parameterized strategy blueprints (16 archetypes x 32
 * parameter combinations). A blueprint is not a proven profitable strategy:
 * selection requires symbol/timeframe/regime-matched matured VALIDATION records.
 * TEST records are deliberately not accepted by this module.
 */
export type StrategyLibraryFamily =
  | 'trend-following' | 'momentum-continuation' | 'mean-reversion'
  | 'volatility-breakout' | 'liquidity-imbalance' | 'orderflow-confirmation'
  | 'funding-contrarian' | 'open-interest-breakout' | 'liquidation-reversal'
  | 'multi-timeframe-confluence' | 'news-event-filter' | 'range-fade'
  | 'vwap-reversion' | 'ichimoku-trend' | 'donchian-breakout' | 'atr-channel';

export type StrategyParameters = {
  fastPeriod: 8 | 12;
  slowPeriod: 21 | 34;
  rsiPeriod: 10 | 14;
  entryThreshold: 0.2 | 0.3;
  volatilityMultiplier: 1.5 | 2;
};

export type StrategyBlueprint = {
  id: string;
  name: string;
  family: StrategyLibraryFamily;
  parameters: StrategyParameters;
  executionStatus: 'SUPPORTED_FAMILY' | 'RESEARCH_ONLY';
  requiredEvidence: string[];
  libraryVersion: 'dro-strategy-library-v1';
};

export type StrategyValidationRecord = {
  strategyId: string;
  symbol: string;
  interval: string;
  regime: string;
  split: 'VALIDATION' | 'TEST' | 'TRAIN';
  samples: number;
  netExpectancyPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  matured: true;
  sourceId: string;
  evaluatedAt: number;
};

export type StrategyLibraryRanking = {
  status: 'RANKED' | 'NO_VALIDATED_CANDIDATE';
  symbol: string;
  interval: string;
  regime: string;
  ranked: Array<{
    blueprint: StrategyBlueprint;
    samples: number;
    netExpectancyPct: number;
    profitFactor: number;
    maxDrawdownPct: number;
    conservativeScore: number;
  }>;
  blockedCount: number;
  policy: {
    minimumValidationSamples: number;
    testSetUsedForSelection: false;
    requiresPositiveNetExpectancy: true;
    requiresProfitFactorAboveOne: true;
  };
  reasons: string[];
};

const FAMILY_SPECS: Array<{ family: StrategyLibraryFamily; label: string; requiredEvidence: string[]; supported: boolean }> = [
  { family: 'trend-following', label: 'Trend Following', requiredEvidence: ['closed_ohlcv'], supported: true },
  { family: 'momentum-continuation', label: 'Momentum Continuation', requiredEvidence: ['closed_ohlcv'], supported: true },
  { family: 'mean-reversion', label: 'Mean Reversion', requiredEvidence: ['closed_ohlcv'], supported: true },
  { family: 'volatility-breakout', label: 'Volatility Breakout', requiredEvidence: ['closed_ohlcv'], supported: true },
  { family: 'liquidity-imbalance', label: 'Liquidity Imbalance', requiredEvidence: ['synchronized_orderbook'], supported: true },
  { family: 'orderflow-confirmation', label: 'Order Flow Confirmation', requiredEvidence: ['synchronized_orderbook', 'trades'], supported: true },
  { family: 'funding-contrarian', label: 'Funding Contrarian', requiredEvidence: ['historical_funding'], supported: true },
  { family: 'open-interest-breakout', label: 'Open Interest Breakout', requiredEvidence: ['historical_open_interest', 'trades'], supported: true },
  { family: 'liquidation-reversal', label: 'Liquidation Reversal', requiredEvidence: ['historical_liquidations', 'trades'], supported: true },
  { family: 'multi-timeframe-confluence', label: 'Multi-Timeframe Confluence', requiredEvidence: ['closed_ohlcv_multiple_timeframes'], supported: true },
  { family: 'news-event-filter', label: 'News/Event Filter', requiredEvidence: ['timestamped_verified_news'], supported: true },
  { family: 'range-fade', label: 'Range Fade', requiredEvidence: ['closed_ohlcv'], supported: true },
  { family: 'vwap-reversion', label: 'VWAP Reversion', requiredEvidence: ['closed_ohlcv', 'session_vwap'], supported: false },
  { family: 'ichimoku-trend', label: 'Ichimoku Trend', requiredEvidence: ['closed_ohlcv'], supported: false },
  { family: 'donchian-breakout', label: 'Donchian Breakout', requiredEvidence: ['closed_ohlcv'], supported: false },
  { family: 'atr-channel', label: 'ATR Channel', requiredEvidence: ['closed_ohlcv'], supported: false },
];

const FAST = [8, 12] as const;
const SLOW = [21, 34] as const;
const RSI = [10, 14] as const;
const ENTRY = [0.2, 0.3] as const;
const VOL = [1.5, 2] as const;

function buildLibrary(): StrategyBlueprint[] {
  const rows: StrategyBlueprint[] = [];
  for (const spec of FAMILY_SPECS) {
    for (const fastPeriod of FAST) for (const slowPeriod of SLOW) {
      if (fastPeriod >= slowPeriod) continue;
      for (const rsiPeriod of RSI) for (const entryThreshold of ENTRY) for (const volatilityMultiplier of VOL) {
        const parameters: StrategyParameters = { fastPeriod, slowPeriod, rsiPeriod, entryThreshold, volatilityMultiplier };
        const suffix = `f${fastPeriod}-s${slowPeriod}-r${rsiPeriod}-e${Math.round(entryThreshold * 10)}-v${Math.round(volatilityMultiplier * 10)}`;
        rows.push({
          id: `${spec.family}:${suffix}`,
          name: `${spec.label} (${suffix})`,
          family: spec.family,
          parameters,
          executionStatus: spec.supported ? 'SUPPORTED_FAMILY' : 'RESEARCH_ONLY',
          requiredEvidence: [...spec.requiredEvidence],
          libraryVersion: 'dro-strategy-library-v1',
        });
      }
    }
  }
  return rows;
}

export const DRO_STRATEGY_LIBRARY: readonly StrategyBlueprint[] = Object.freeze(buildLibrary());
export const DRO_STRATEGY_LIBRARY_SIZE = DRO_STRATEGY_LIBRARY.length;

export function rankStrategyLibrary(input: {
  symbol: string;
  interval: string;
  regime: string;
  records: StrategyValidationRecord[];
  now?: number;
  minimumSamples?: number;
  maximumDrawdownPct?: number;
}): StrategyLibraryRanking {
  const symbol = input.symbol.trim().toUpperCase();
  const interval = input.interval.trim();
  const regime = input.regime.trim();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !interval || !regime) throw new Error('A valid symbol, interval and regime are required.');
  const now = input.now ?? Date.now();
  const minimumSamples = input.minimumSamples ?? 30;
  const maximumDrawdownPct = input.maximumDrawdownPct ?? 20;
  if (!Number.isFinite(now) || !Number.isInteger(minimumSamples) || minimumSamples < 30 ||
      !Number.isFinite(maximumDrawdownPct) || maximumDrawdownPct <= 0 || maximumDrawdownPct > 100) {
    throw new Error('Invalid library ranking policy.');
  }
  const byId = new Map(DRO_STRATEGY_LIBRARY.map(row => [row.id, row]));
  const valid = new Map<string, StrategyValidationRecord>();
  let blockedCount = 0;
  for (const row of input.records) {
    const blueprint = byId.get(row.strategyId);
    const validRow = blueprint && blueprint.executionStatus === 'SUPPORTED_FAMILY' &&
      row.split === 'VALIDATION' && row.matured === true &&
      row.symbol.toUpperCase() === symbol && row.interval === interval && row.regime === regime &&
      Number.isInteger(row.samples) && row.samples >= minimumSamples &&
      Number.isFinite(row.netExpectancyPct) && row.netExpectancyPct > 0 &&
      Number.isFinite(row.profitFactor) && row.profitFactor > 1 &&
      Number.isFinite(row.maxDrawdownPct) && row.maxDrawdownPct >= 0 &&
      row.maxDrawdownPct <= maximumDrawdownPct && typeof row.sourceId === 'string' && row.sourceId.trim().length > 0 &&
      Number.isFinite(row.evaluatedAt) && row.evaluatedAt <= now;
    if (!validRow) { blockedCount++; continue; }
    const previous = valid.get(row.strategyId);
    if (!previous || row.evaluatedAt > previous.evaluatedAt) valid.set(row.strategyId, row);
  }
  const ranked = [...valid.entries()].map(([id, row]) => {
    const blueprint = byId.get(id)!;
    const confidence = Math.min(1, row.samples / 100);
    const conservativeEdge = row.netExpectancyPct - (1.96 * Math.max(0.01, Math.abs(row.netExpectancyPct)) / Math.sqrt(row.samples));
    const score = (conservativeEdge * 8 + Math.min(3, row.profitFactor) * 4 - row.maxDrawdownPct * 0.35) * confidence;
    return {
      blueprint, samples: row.samples, netExpectancyPct: row.netExpectancyPct,
      profitFactor: row.profitFactor, maxDrawdownPct: row.maxDrawdownPct,
      conservativeScore: Number(score.toFixed(4)),
    };
  }).filter(row => row.conservativeScore > 0)
    .sort((a, b) => b.conservativeScore - a.conservativeScore || b.samples - a.samples || a.blueprint.id.localeCompare(b.blueprint.id));
  return {
    status: ranked.length ? 'RANKED' : 'NO_VALIDATED_CANDIDATE',
    symbol, interval, regime, ranked, blockedCount,
    policy: { minimumValidationSamples: minimumSamples, testSetUsedForSelection: false, requiresPositiveNetExpectancy: true, requiresProfitFactorAboveOne: true },
    reasons: ranked.length ? [] : ['No strategy variant has enough positive, matured, regime-matched VALIDATION evidence. Do not select a strategy from TRAIN or TEST data, or from unverified assumptions.'],
  };
}
