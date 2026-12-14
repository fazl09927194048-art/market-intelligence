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

## Funding limitation is an intentional hard gate

Historical funding payments are not yet stored or charged in this evaluator. Therefore it never returns an actionable `selected` strategy: `selected` is always null and `selectionScore` is always null. It may expose a `researchLeader` and `researchScore` based only on validation as a diagnostic, with `historical_funding_costs` listed as missing evidence. This is not a trading recommendation and must not be connected to live execution.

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

1. Implement historical funding-rate ingestion and coverage validation.
2. Apply side-aware funding cash flows to each trade using event timestamps and mark prices.
3. Add per-variant persistence with immutable source identity and idempotent trade IDs.
4. Enable final selection only after funding coverage, cost assumptions and independent TEST review pass.
5. Expand to synchronized historical OI, liquidations, order book, verified news and multi-timeframe archives.

CI and a production deployment must pass before the API is considered available on the live website.
