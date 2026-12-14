# DRO Strategy Intelligence Library

## Current library shape

The first library release contains 512 deterministic parameterized blueprints:
- 16 strategy archetypes.
- 32 parameter configurations per archetype.
- 12 archetypes correspond to strategy families already represented in the adaptive router.
- 4 additional archetypes (VWAP reversion, Ichimoku trend, Donchian breakout, ATR channel) are explicitly research-only until their signal implementations and tests are completed.

These are 512 distinct configurations, not 512 independently invented trading theories or 512 trained AI models. Shared archetypes reuse a controlled signal family with different parameter sets. The library version is `dro-strategy-library-v1`.

## Selection contract

`rankStrategyLibrary` ranks only a matured, source-attributed, symbol + timeframe + regime-matched VALIDATION record. It rejects:
- TRAIN and TEST records for selection;
- unsupported research-only archetypes;
- fewer than 30 validation samples by default;
- non-positive net expectancy;
- profit factor at or below 1;
- drawdown above the configured limit;
- future-dated or unattributed evidence.

A ranking is not a trade signal. The real-time adaptive router still owns evidence readiness, market regime, scenario agreement and NO_TRADE governance. A parameter variant must not be promoted into live selection merely because it exists.

## Important current limitation

The 512-entry catalogue and its evidence-gated ranking function are now in the integration branch with dedicated tests. The live adaptive router has not yet been converted to consume per-variant validation records. Until that integration and a variant-level historical evaluation pipeline are complete, DRO must not claim that it is already testing all 512 variants for every live chart or automatically choosing a proven best variant.

The historical tournament still suppresses selection scores and learning-memory ingestion while historical funding costs are incomplete. No exchange orders are created by this library.

## Next implementation stages

1. Build historical funding ingestion and complete funding-aware net PnL.
2. Build variant-level walk-forward evaluation, including purged validation and untouched TEST reporting.
3. Persist per-variant outcomes with source provenance and deduplication.
4. Connect the router to the library as a two-stage selector: choose a valid archetype, then choose a validated parameter variant for the exact symbol, interval and regime.
5. Add additional data-dependent families only when their evidence sources are synchronized, licensed and historically available.
6. Validate on paper and exchange testnet before considering any live-trading enablement.

## Variant-level evaluator update

A first 512-variant chronological Walk-Forward evaluator now exists in `lib/dro-cognitive-core/strategy-variant-walk-forward.ts`, with a protected API at `POST /api/strategy-variant-walk-forward`. It evaluates all catalogue entries against the same persisted Futures OHLCV sample, separates TRAIN / VALIDATION / TEST, purges horizon-crossing opportunities, and reports per-variant metrics. The endpoint requires 180–10,000 stored closed candles and the existing learning-write authorization.

The evaluator deliberately does **not** select a live or final best strategy yet. Since historical funding cash flows are not included, all actionable `selectionScore` values are suppressed and `selected` remains null. A validation-only `researchLeader` may be shown for diagnostics, clearly marked as research-only. See `docs/strategy-variant-walk-forward.md` for the exact contract.
