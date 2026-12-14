# Historical Strategy Tournament

The tournament is an offline/paper-only evaluation path. It does not create, amend, or cancel exchange orders.

## API

`POST /api/strategy-tournament`

The endpoint is write-protected by the same token policy as learning writes. In production, configure `DRO_LEARNING_TOKEN` (or the existing supported learning token fallback) before calling it. The request is rate-limited to three calls per minute per client key.

Example:

```bash
curl -X POST "$DRO_URL/api/strategy-tournament" \
  -H "Authorization: Bearer $DRO_LEARNING_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","interval":"15m","limit":500}'
```

Allowed intervals are 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w and 1M. The limit must be 120–500 closed candles.

## Data and safety rules

- The endpoint uses Binance USD-M Futures candles only. It never substitutes Spot history.
- The latest candle must be closed and the latest observation must be recent for its interval.
- The current implementation does not attach historical order-book, trades-delta, funding, open-interest, liquidation or news evidence. Those evidence-dependent strategies remain blocked.
- Auxiliary evidence supplied to the engine must include source identity, a validated flag, observation time, receipt time and adequate coverage. Default minimum coverage is 70%.
- All strategies share the same chronological Train / Validation / Test partitions, execution assumptions and data window.
- Only Validation metrics affect selection. Test metrics are reporting-only.
- Entry is at the next candle open. If stop and target both touch in one candle, stop wins. Costs are explicit assumptions (5 bps fee and 2 bps slippage per side in the API), not observed fills.
- Only matured outcomes are sent to strategy memory. Duplicate trade IDs are ignored.
- The response reports whether each record was persisted to the configured database or remains runtime-only.

## Request protection

- Production writes fail closed if no learning token is configured.
- The endpoint applies a per-client rate limit and an 8 KiB request-body limit.
- This is not a live-trading endpoint. Live trading remains separately disabled pending testnet validation.

## Interpreting results

A strategy with fewer than 30 Validation trades is not eligible for selection. A blocked strategy lacks the required evidence; it must not be interpreted as a losing strategy. Backtest metrics are historical estimates and do not establish future profitability.
