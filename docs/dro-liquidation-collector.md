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
- The collector's in-memory queue is bounded (20,000 events). Without the optional persistent spool, a process crash can lose queued-but-unacknowledged events; database idempotency protects retries, not process crashes. Run under a supervisor and alert on restarts, queue growth, stale heartbeat, and per-symbol inactivity.
- Non-retryable HTTP 4xx responses stop stream ingestion and set a failing process exit code rather than silently discarding data. HTTP 408, 429 and 5xx responses retain the queue and retry.
- The endpoint requires both the learning token and HMAC signature and reports `liveOrdersCreated: false`.
- The worker is not provisioned by this repository change. Configure it as a Render Background Worker only after approving the additional service/plan and setting the two secrets privately in Render. Do not put secret values in `render.yaml`, GitHub, logs, or chat.
- The process needs a Node runtime that exposes the built-in `WebSocket` global. Verify this runtime prerequisite in the selected Render Node version before provisioning.


## Durable collector health reporting

The worker also posts a signed heartbeat to
`/api/historical-data/liquidations/health` immediately at startup and every 60 seconds.
It uses the same `DRO_LEARNING_TOKEN` and HMAC secret as the ingestion endpoint.
The heartbeat persists collector identity, connection state, queue depth, aggregate
received/rejected counters, and per-symbol event counters plus each symbol's last event
timestamp. Set `DRO_LIQUIDATION_COLLECTOR_ID` to a stable, non-secret identifier when
running more than one collector; the default is `render-liquidation-collector`.

The health endpoint accepts only a bounded, fresh heartbeat with a valid signature and
persists it transactionally. Health lookups fail closed when no row exists, the heartbeat
is older than 90 seconds, the queue is at/above the safety threshold, the stream is
disconnected, or that symbol has no recent observed event. A quiet symbol is therefore
reported as **unverified**, never as zero liquidation activity.

The stored-event loader is limited to one symbol, a maximum 24-hour query window, and
5,000 rows. It reports the observed time span and always marks complete historical
coverage as false: Binance `forceOrder` remains a throttled snapshot stream. Neither
heartbeat persistence nor the loader is wired to live trading approval.


## Optional persistent disk spool

For production worker deployments, set `DRO_LIQUIDATION_SPOOL_FILE` to an absolute path
on a **persistent mounted disk**, for example
`/var/data/dro-liquidations/events.jsonl`. The collector replays this append-only JSONL
queue on startup, writes each validated event to disk before adding it to memory, and
removes acknowledged batches atomically only after the API confirms database persistence. Appends and acknowledgement replacements are fsynced (including the containing directory after rename) before the in-memory queue is advanced.
Retries remain safe because the ingestion table uses idempotent event keys.

The spool is bounded by the same 20,000-event capacity and a 64 MiB file limit. If a
record is malformed, the spool is full, or a disk write fails, the worker refuses to
silently discard the event and closes the stream for backpressure. Without this setting,
the worker uses its bounded in-memory queue and logs a durability warning. Do not point
the spool at an ephemeral filesystem and assume it survives restarts; provision a
persistent disk and monitor its free space before relying on restart recovery.
