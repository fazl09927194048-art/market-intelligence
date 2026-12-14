# DRO Market Data Quality Dashboard

## Routes
- UI: `/dro/data-quality`
- Read-only API: `GET /api/dro/data-quality?symbol=BTCUSDT`

The API exposes aggregate persisted-evidence diagnostics only:
- source health states for database, open interest, funding, liquidation stream and synchronized price/taker flow;
- observation counts and receipt-window coverage for OI and funding;
- last observation timestamps;
- synchronized three-candle price/taker-flow summary;
- warnings from the derivatives pressure service.

It does not return exchange credentials, raw event payloads, collector signatures, or execution controls. It is read-only and always declares that it cannot authorize directional approval or create live orders. The API requires `DATABASE_URL` and applies a best-effort in-memory rate limit. Because the limiter is process-local, it is not a distributed quota and may reset or vary across serverless instances; deploy a shared limiter before treating it as a production abuse-control boundary.

## Historical archive integrity
- Historical Futures candle batches are revalidated at the persistence boundary, even when they were produced by the exchange parser. The guard checks closed-candle timestamps, UTC interval boundaries (including weekly and monthly calendar boundaries), ordering/non-overlap, OHLC invariants, non-negative volume/trade fields, and taker-buy volume bounds.
- OI and funding writes validate symbol, requested time window, closed timestamps, numeric ranges, ordering, and per-ingest caps before opening a database connection. Persisted rows and coverage receipts are checked again when loaded for analysis.
- OI history can omit periods with no trades. A complete API request and its receipt record describe ingestion completion, not a guarantee of one observation per interval.
- Funding and OI coverage receipts must not include future timestamps. Invalid batches fail closed rather than recording coverage.

## Interpretation rules
- `COVERED` means the archive's persisted ingestion receipts cover the requested time window; it does not prove that the upstream exchange never omitted an event.
- Liquidation data is explicitly `THROTTLED_SNAPSHOTS_NOT_COMPLETE_HISTORY`. A count of zero means no stored observation was found in the queried window, not that no liquidations occurred.
- A missing or stale synchronized candle-flow sample is unavailable evidence, not neutral market pressure.
- Derivatives setup analysis requires the latest OI observation to be no older than 10 minutes and the latest funding observation to be no older than 9 hours. These freshness budgets are stricter than the archive query windows; a complete receipt window does not make an old observation fresh.
- A source marked healthy is not a trade signal, profitability estimate, or execution-readiness certification.
- The UI refreshes every 60 seconds. Manual refreshes share the same process-local API rate limit. This limit is a load-shedding safeguard, not a global per-user quota.

## Operational prerequisites
The derivatives service reads persisted OI, funding, liquidation, collector heartbeat and Futures candle data. A configured database alone does not mean all archives are populated. Review source-specific warnings and timestamps before relying on any evidence.
