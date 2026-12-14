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

1. Add automated coverage monitoring and scheduled backfills for the funding archive.
2. Add synchronized historical open interest, liquidations, order book, verified news and multi-timeframe archives.
3. Add realistic fill, spread, partial-fill and fee-tier models, then independently review TEST results.
4. Add per-variant result persistence with immutable dataset fingerprints and reproducible run IDs.
5. Keep final selection and live execution disabled until the full evidence and governance gates pass.

CI and a production deployment must pass before the API is considered available on the live website.
