# DRO 512-Variant Walk-Forward Evaluator

## What is implemented

`lib/dro-cognitive-core/strategy-variant-walk-forward.ts` evaluates every entry in `DRO_STRATEGY_LIBRARY` on the same persisted, closed Binance USD-M Futures OHLCV window. Each variant has a distinct parameter identity and reports TRAIN, VALIDATION and TEST metrics separately.

The evaluator currently has executable OHLCV signal implementations for trend-following, momentum-continuation, mean-reversion, volatility-breakout and range-fade. Ichimoku, Donchian and ATR-channel implementations are present but remain research-only pending independent review and promotion. VWAP remains research-only because session VWAP evidence is not supplied. Funding, open-interest, liquidation, order-book, multi-timeframe and news families are blocked when their required historical evidence is absent.

## Validation and execution rules

- Chronological 60/20/20 TRAIN / VALIDATION / TEST partitions by default.
- Signals are formed only after a candle closes; entries occur at the next candle open.
- Trade outcomes are bounded to their own partition; observations whose fixed horizon would cross a partition boundary are purged.
- Intrabar stop and target collisions use stop-first handling; stop gaps receive adverse opening-price treatment.
- Fees and slippage are explicit configurable assumptions, currently 5 bps and 2 bps per side in the API.
- Minimum 30 matured validation trades by default, positive expectancy, profit factor above one, positive 95% lower expectancy bound and drawdown at or below 20% are required for a research candidate.
- TEST metrics are reporting-only and cannot affect the validation research leader.
- The validation lower confidence bound uses a conservative one-sided Bonferroni correction across all 512 catalogue variants (z = 3.72), reducing winner's-curse risk from testing many parameter combinations.

## Historical funding archive and hard gates

`lib/historical-futures-funding.ts` retrieves Binance USD-M `/fapi/v1/fundingRate` events with bounded pagination, validates symbol, event timestamp, rate and mark price, and persists the source identity/version plus an idempotent `(source, symbol, fundingTime)` key. Requested time windows are recorded as coverage only after pagination completes; an event cap cannot silently mark a partial archive as complete.

POST `/api/historical-data/funding/ingest` uses the existing learning-write token, request-size guard, rate limit and PostgreSQL requirement. Example body:

```json
{
  "symbol": "BTCUSDT",
  "startTime": 1700000000000,
  "endTime": 1700600000000
}
```

The evaluator loads archived events and coverage for the candle window. Funding cash flow uses each event's mark price and unit entry notional: positive rates mean longs pay and shorts receive; negative rates reverse the flow. Events are charged on `(entryTime, exitTime]` (entry-exclusive, exit-inclusive). If any simulated trade interval lacks archived coverage, its displayed return is provisional before funding and the variant is disqualified from research ranking. Missing funding intervals are never silently accepted as zero-cost results.

Even when funding coverage is complete, `selected` remains null and `selectionScore` remains null. Independent TEST review and execution-governance checks are still required before any final selection. This is not a trading recommendation and is not connected to live execution.

## Historical open-interest archive

`lib/historical-futures-open-interest.ts` retrieves Binance USD-M historical Open Interest Statistics from `/futures/data/openInterestHist` for supported periods (5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d). It validates symbol, timestamps, positive open-interest quantity and notional value, strict ordering, bounded pagination and the exchange's latest-month retention window. Observations are persisted with source/version provenance and idempotent keys.

POST `/api/historical-data/open-interest/ingest` is protected by the existing DRO learning-write authorization, rate-limited, body-size guarded and requires PostgreSQL. Strategy Lab exposes an `ARCHIVE HISTORICAL OPEN INTEREST` action.

**Important data-quality caveat:** Binance documents that periods with no trades may have no observation and are omitted. Therefore a successfully archived request window is not proof that every interval has a data point. The system preserves these gaps; it does not interpolate or fabricate OI. This archive is currently stored and validated but is not yet used to qualify or rank OI-dependent strategy families. That integration requires explicit timestamp alignment and missing-observation vetoes.

## Liquidation stream capture archive

`lib/historical-futures-liquidations.ts` validates Binance USD-M `<symbol>@forceOrder` WebSocket envelopes, maps SELL liquidation orders to liquidated LONG positions and BUY orders to liquidated SHORT positions, and records the last-fill notional from the reported average price and last-filled quantity. The archive uses an idempotent key based on source, symbol, order ID and trade time.

POST `/api/historical-data/liquidations/ingest` accepts a JSON array of Binance force-order envelopes. It requires both the normal DRO learning-write authorization and an HMAC-SHA256 signature in `X-DRO-Signature`, calculated over the exact raw request body using the server-side `DRO_LIQUIDATION_INGEST_SECRET`. The secret must be configured privately on the server and in the trusted collector; never put it in browser code or commit it to the repository. Requests are size-limited, rate-limited, validated and persisted transactionally.

**Critical completeness limitation:** Binance's force-order WebSocket stream is throttled and publishes liquidation snapshots, not a complete historical liquidation tape. This endpoint stores captured events only. It does not backfill older liquidations, prove there were no omitted events, or mark a time range as complete. No liquidation-dependent strategy may be ranked from this archive until a separately monitored collector establishes connection health, capture gaps, symbol coverage and retention. The archive is not yet wired into strategy scoring.

## Protected API

POST `/api/strategy-variant-walk-forward`

Requires the existing DRO learning-write authorization and configured PostgreSQL history. Request body example:

```json
{
  "symbol": "BTCUSDT",
  "interval": "15m",
  "limit": 5000,
  "horizonBars": 12
}
```

The endpoint accepts 180 to 10,000 persisted, fully closed Futures candles, is rate-limited, returns `Cache-Control: no-store`, and never submits exchange orders. It reports the 512-variant research evaluation and explicitly returns `selectionEnabled: false` until historical funding costs are modeled.

## Next steps

1. Add timestamp-aligned OI features with explicit missing-point vetoes; do not treat the query window as dense coverage.
2. Build and supervise a trusted Binance forceOrder WebSocket collector; monitor disconnects and missing symbols before any liquidation-derived strategy is eligible.
3. Add automated coverage monitoring and scheduled backfills for funding and OI archives.
4. Add realistic fill, spread, partial-fill and fee-tier models, then independently review TEST results.
5. Add per-variant result persistence with immutable dataset fingerprints and reproducible run IDs; keep final selection and live execution disabled until all evidence and governance gates pass.

CI and a production deployment must pass before the API is considered available on the live website.
