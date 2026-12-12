# DRO Brain Audit — 2026-12-12

Audited branch: `integration/dro-site-completion`  
Repository: `fazl09927194048-art/market-intelligence`

## Executive assessment

DRO is an **advanced deterministic market-intelligence prototype** with a meaningful analysis pipeline, specialist roles, scenario generation, invalidation gates, risk controls, and learning components. It is **not yet a validated autonomous trading AI** and should not be described as a profitable or production-proven system.

The 33 entries in `lib/analysts.ts` are 33 specialist rule-based roles, not 33 independent foundation models. Several roles currently share the same source features, while some evidence classes are intentionally unavailable and should abstain rather than invent a directional view.

## Current brain pipeline

1. **Market acquisition** — `lib/market-advanced.ts`: Binance USD-M Futures first, Spot fallback, OHLCV, snapshots of order book and recent trades, funding and current open interest.
2. **Technical analysis** — `lib/technical.ts`: EMA, RSI, MACD, Bollinger bands, VWAP, ATR, recent structure, volatility and order-book notional imbalance.
3. **Regime detection** — `lib/market-regime.ts`: heuristic classification into trend, range, breakout, reversal and volatility regimes.
4. **Specialist opinions** — `lib/analyst-brain.ts`: 33 role definitions, deterministic scores, evidence/conflicts and analyst-memory context.
5. **Consensus and audit** — `synthesizeOpinions`, `buildDecisionAudit`, `buildDecisionTrace`: weighted direction, dissent, evidence families and trace contributions.
6. **Scenario engine** — `lib/scenario-engine.ts`: bullish/base/bearish model-weighted scenarios.
7. **Multi-timeframe analysis** — `lib/multi-timeframe.ts`: sampled timeframe trend and momentum alignment.
8. **Risk and invalidation** — `lib/risk-engine.ts`, `lib/dynamic-risk-engine.ts`, `lib/invalidation-engine.ts`: market risk, sizing constraints and NO_TRADE gates.
9. **Forecast and memory** — `lib/analyst-memory.ts`, `lib/forecast-snapshots.ts`, `lib/forecast-evaluation.ts`: predictions, matured outcomes and persisted forecast metrics.
10. **Strategy research** — `lib/backtest.ts`, `lib/learning-lab.ts`, `lib/strategy-evolution.ts`: backtest experiments, forward metrics and candidate promotion gates.
11. **Chart vision** — optional server-side image evidence; the core market engine does not require an external vision API key.

## Findings by subsystem

### 1. Market data — partially mature

**Implemented**
- Futures-first price, candles, order book and recent trades.
- Spot fallback is available and warnings disclose incomplete Futures microstructure.
- Funding and current open-interest snapshots.
- Per-source health and warnings.

**Gaps**
- No connected live Futures liquidation force-order stream.
- Open interest is a point-in-time snapshot; no OI change, acceleration or historical series is used by the OI analyst.
- Funding is a current snapshot, not a funding-history model.
- Order book is a REST snapshot, not a synchronized depth stream with sequence-gap recovery.
- Trade flow uses a small recent-trade sample rather than persistent 1m/5m/15m aggregates.
- Source validation still needs to distinguish an HTTP-success response containing empty/null data from a genuinely healthy feed.

### 2. Technical analysis and regime — useful baseline, not calibrated

EMA, RSI, MACD, Bollinger, VWAP, ATR and basic structure are present. Support/resistance currently rely on recent local extremes. Regime classification is threshold-based and does not yet use a calibrated regime model, historical ATR percentiles, ADX, volatility clustering or a robust multi-timeframe state model.

### 3. The 33 specialist roles — breadth exists, independence is incomplete

Roles include trend, momentum, volatility, volume, liquidity, Futures, structure, breakout, mean reversion, scalp, swing, risk, news, event, macro, correlation, BTC, ETH, altcoin, on-chain, funding, OI, liquidation, order flow, pattern, Fibonacci, support, resistance, forecast, critic, verifier and consensus.

**Important evidence gaps**
- On-chain has no connected data source and correctly abstains.
- Correlation and altcoin breadth were previously proxying general technical inputs; the current branch makes these roles abstain until genuine cross-asset/breadth evidence exists.
- OI role now abstains from directional scoring because only a current snapshot is available.
- Liquidation role abstains when the feed is unavailable.
- News, sentiment and event roles still share overlapping title-derived news features.
- BTC/ETH roles currently express asset-specific price structure, not dominance, ecosystem flows or relative strength.

### 4. Consensus — core correctness improved; family bias remains

The branch fixes two structural problems:
- Adaptive analyst performance weight is applied once, not once in the opinion and again in consensus.
- The consensus meta-role is excluded from voting and from the decision trace; critic and verifier are also non-voting roles.

Remaining issue: consensus still aggregates individual analysts, so correlated roles can count the same evidence more than once. Next step is family-balanced consensus: first aggregate within independent evidence families, then combine family scores with calibrated reliability and confidence.

### 5. Critic and verifier — not yet full adversarial agents

The critic currently does not perform a full independent challenge of every thesis. The verifier reports basic coverage but does not yet validate all timestamps, source consistency, price discrepancies, missing fields, stale candles, outliers or duplicated evidence.

Required next step: explicit challenge packets and machine-checkable verification results that can downgrade or veto a decision.

### 6. Scenarios and confidence — heuristic, not probability-calibrated

Scenario probabilities are explicitly documented as model-weighted estimates, not statistically calibrated win probabilities. Analyst confidence is a heuristic score, not a measured probability of correctness. Neither should be presented as a proven win probability.

Required next step: rolling out-of-sample calibration, reliability curves, Brier score, calibration error by symbol/regime/timeframe and confidence buckets.

### 7. Learning and memory — foundations exist; trust and persistence need hardening

Analyst memory supports persistence, profile weights, prediction records and outcome evaluation. Forecast snapshots have a separate persisted evaluation path.

Gaps:
- Analyst outcome evaluation uses a later observed price after a minimum horizon, rather than a fully captured price path and execution-aware outcome.
- Persistence helpers can swallow database errors; the API does not yet expose a reliable persisted-vs-process-only status.
- A cold-start database hydration failure can leave the process using empty in-memory history until restart.
- Forecast evaluation needs a verified scheduled invocation; a route alone does not prove that the learning cycle runs continuously.
- Recent trade outcomes are counted by the orchestrator but are not yet integrated into specialist weighting with verified execution provenance.
- The separate `dro-learning` in-memory prediction path is not yet unified with the analyst-memory and forecast-snapshot systems.

### 8. Backtesting and strategy evolution — not yet sufficient for release decisions

There are two research paths:
- `lib/backtest.ts` generates signals from historical technical candles, but its evaluation uses future closes and does not model fees, slippage, funding, intrabar high/low ordering, concurrent exposure or exchange fills.
- `lib/learning-lab.ts` includes fee/slippage inputs, but consumes caller-supplied signals. Its forward split cannot prove that those signals were generated without future-data leakage.

Strategy promotion checks sample size, win rate, profit factor, return, drawdown and forward metrics, but candidate provenance and independent walk-forward generation need hardening before promotion can be trusted.

### 9. Risk and execution — good safety direction, live execution still gated

The project contains market-risk scoring, dynamic sizing inputs, invalidation rules, order idempotency, fee accounting and exchange reconciliation. Recent branch work separates critical Futures feeds from optional feed outages for risk gating and classifies the disconnected liquidation stream as degraded rather than as a confirmed zero.

Live autonomous entry remains intentionally blocked until exchange-side protection placement and verification, partial-fill recovery, close behavior and Testnet reconciliation are proven. Keep live trading disabled.

## Changes made in this audit branch

- Removed double application of adaptive analyst weights.
- Excluded the consensus meta-role from its own vote and decision trace.
- Made missing volume, order-book, OI, funding-history, correlation, altcoin-breadth, Fibonacci and order-flow evidence abstain instead of manufacturing directional scores.
- Corrected the Futures funding contrarian sign and removed direction derived merely from the presence of a current OI snapshot.
- Optimized multi-timeframe analysis to fetch only the required candle series, not the full multi-endpoint market bundle for every timeframe.
- Corrected the standalone analyst API to use Futures order-book data when available and pass the requested timeframe into analyst memory.
- Hydrate analyst memory before the memory API reads or writes.
- Added token protection for learning writes, backtest submissions, learning cycles and candidate changes. Production writes fail closed unless `DRO_LEARNING_TOKEN`, `FORECAST_EVALUATION_TOKEN` or `CRON_SECRET` is configured.
- Classified the unconnected liquidation stream as degraded and changed risk gates to distinguish critical Futures price/candle feeds from optional feeds.
- Added focused tests for consensus weighting, self-voting, missing evidence, multi-timeframe classification, learning authorization and critical-vs-optional feed gating.

## Prioritized remaining work

### P0 — correctness and trustworthy evidence
1. Add strict per-source response validation and source timestamps; never mark null/empty critical data healthy.
2. Build synchronized Futures depth/trade-flow streams or a robust provider-backed equivalent.
3. Connect liquidation force-order data and historical OI/funding series; add explicit freshness and coverage gates.
4. Replace individual-vote aggregation with family-balanced consensus and cap duplicated evidence.
5. Implement a real critic challenge report and a verifier that checks source freshness, consistency and completeness.
6. Make memory persistence status observable; retry hydration safely and distinguish persistent learning from process-only memory.
7. Unify forecast and analyst outcome evaluation around exact evaluation horizons, OHLC path, invalidation, costs and provenance.
8. Replace close-only backtesting with OHLC high/low path simulation, fees, slippage, funding, exposure and deterministic walk-forward tests.
9. Verify all learning write routes are configured with a server-only token in production.
10. Finish Binance Testnet entry, protection, partial-fill, close, fee and reconciliation scenarios before considering live execution.

### P1 — richer market intelligence
1. On-chain flows and entity/whale activity.
2. Real cross-asset correlation, BTC dominance, market breadth and altcoin relative strength.
3. Funding/OI divergence, liquidation clusters, basis term structure and long/short ratios.
4. News-body/event extraction, cross-source deduplication, source verification and multilingual coverage.
5. Chart-image evidence extraction with confidence, coordinate/scale uncertainty and conflict localization.
6. Regime-specific parameter validation and per-family specialist performance reports.

### P2 — productization and measurable quality
1. A DRO Brain dashboard showing every source's status, freshness, each analyst's evidence, family consensus, critic challenges and invalidation codes.
2. Public benchmark reports by symbol, timeframe and regime.
3. Long-running Paper Trading and shadow-mode reports with complete net P/L and risk metrics.
4. Versioned model/rule releases with reproducible datasets, rollback and audit history.

## Acceptance criteria before calling DRO production-grade

- No directional opinion without valid, timestamped evidence.
- Every specialist has a defined unique input contract and can return `NO_DATA`.
- Consensus is family-balanced and does not double-count correlated evidence.
- Critic and verifier produce auditable findings that can block weak decisions.
- Confidence and scenario probabilities are calibrated on untouched out-of-sample data.
- Backtests include realistic costs, OHLC paths, funding and exposure constraints.
- Paper/Testnet results are reproducible and independently reviewable.
- All critical safety, reconciliation and persistence tests pass.
- Production deployment and live trading remain separate explicit approvals.
