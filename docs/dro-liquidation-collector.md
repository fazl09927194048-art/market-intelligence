# DRO Binance USD-M liquidation stream collector

This process captures Binance USD-M `<symbol>@forceOrder` stream snapshots and forwards them to the authenticated DRO ingestion API. It is an auxiliary capture feed, **not a complete liquidation tape or a backfill source**. Binance throttles these events; missing events and reconnect gaps must remain visible in downstream data-quality gates.

## Run locally or as a supervised worker

Use Node.js 20+ and the repository's installed dependencies:

```bash
npm install
npm run collector:liquidations
```

Required environment variables (configure in the worker's secret store; never commit them):

- `DRO_LEARNING_TOKEN`: same learning-write token accepted by the DRO endpoint (at least 24 characters).
- `DRO_LIQUIDATION_INGEST_SECRET`: HMAC-SHA256 signing secret shared only by this collector and the server (at least 32 characters).
- `DRO_LIQUIDATION_SYMBOLS`: comma-separated allowlist, 1–100 symbols; defaults to `BTCUSDT,ETHUSDT`.
- `DRO_LIQUIDATION_INGEST_URL`: optional HTTPS endpoint; defaults to the current DRO site's liquidation ingest route.

The worker opens symbol-specific combined streams, validates envelope shape and symbol allowlisting, batches at most 500 events, signs the exact JSON request body, and retains queued batches until the endpoint confirms database persistence. It retries transient HTTP failures, reconnects with exponential backoff and jitter, logs a periodic heartbeat without secrets, and attempts a bounded graceful drain on SIGTERM/SIGINT.

## Operational safeguards and known limits

- Do not enable strategy ranking based only on this feed. It is throttled and does not provide complete event-level liquidation coverage.
- The collector's in-memory queue is bounded (20,000 events). A process crash can lose queued-but-unacknowledged events; database idempotency protects retries, not process crashes. Run under a supervisor and alert on restarts, queue growth, stale heartbeat, and per-symbol inactivity.
- HTTP 4xx responses stop the process rather than silently discarding data. HTTP 408, 429 and 5xx responses retain the queue and retry.
- The endpoint requires both the learning token and HMAC signature and reports `liveOrdersCreated: false`.
- The worker is not provisioned by this repository change. Configure it as a Render Background Worker only after approving the additional service/plan and setting the two secrets privately in Render. Do not put secret values in `render.yaml`, GitHub, logs, or chat.
- The process needs a Node runtime that exposes the built-in `WebSocket` global. Verify this runtime prerequisite in the selected Render Node version before provisioning.
