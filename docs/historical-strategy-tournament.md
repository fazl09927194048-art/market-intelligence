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


## Persistent historical Futures pipeline

Before running a tournament, ingest closed Binance USD-M Futures candles into the configured PostgreSQL database:

`POST /api/historical-data/ingest`

Example (timestamps are Unix milliseconds; the requested end must be in the past):

```bash
curl -X POST "$DRO_URL/api/historical-data/ingest" \
  -H "Authorization: Bearer $DRO_LEARNING_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","interval":"15m","startTime":1760000000000,"endTime":1761000000000}'
```

The endpoint:
- Requires the learning-write token in production and a configured `DATABASE_URL`.
- Accepts UTC-aligned ranges and at most 10,000 candles per request.
- Fetches Binance USD-M Futures klines in pages, rejects malformed or discontinuous data, and excludes still-forming candles.
- Stores source ID, source version, Futures market type, OHLCV, quote volume, trade count, taker-buy volumes and ingestion time.
- Uses a composite key on source, symbol, interval and candle open time, so re-ingestion is idempotent.
- Does not create exchange orders.

The tournament endpoint now reads the persisted Futures dataset, not an ephemeral Spot fallback or a one-off live candle response. It accepts a limit from 120 to 10,000. The Strategy Lab page is available at `/strategy-lab`; its token field is session-only and is never written to browser storage.

## Important Futures cost limitation

The current history store contains OHLCV and trade-flow aggregates, not historical funding payments. The tournament subtracts configured fee and slippage assumptions but does not subtract funding payments. Therefore the API suppresses selection scores and deliberately skips writing tournament outcomes to strategy-learning memory. The report is preliminary research, not fee-complete Futures performance and not live strategy authorization. Do not compare these results with realized account P/L until historical funding, fee tier and execution/slippage data are incorporated.
