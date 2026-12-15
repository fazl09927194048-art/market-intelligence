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

## Receive-to-analysis latency and Futures depth guard

- Evidence records expose `processingDelayMs`, calculated from the evidence batch's local `fetchedAt` receipt timestamp to the analysis packet's creation time. For Binance candles and recent trades this is a batch-completion-to-analysis measure, not a per-endpoint socket latency measurement; it must not be presented as exchange-to-engine latency.
- An invalid or missing market-batch receipt timestamp is preserved as invalid evidence. Analysis time is never substituted as a fabricated receipt time.
- The USD-M Futures depth synchronizer is attached to the `scripts/dro-futures-depth-collector.ts` WebSocket worker. It requires a bridging diff event after the REST snapshot, enforces `pu` continuity, and invalidates the local book on sequence gaps, crossed books, malformed events, buffer overflow, or stale receipt time.
- The collector runs a one-second freshness guard and publishes authenticated health heartbeats every six seconds. The worker code is present and CI-tested, but it is not deployed or running in Render; until an operator verifies live heartbeat and sequence health, production must not be described as receiving synchronized live depth.
- `checkFreshness(nowMs, maxAgeMs)` defaults to a 5-second budget and clears the book when the last local receipt is too old or in the future.


## USD-M Futures depth stream worker

- Worker command: `npm run collector:futures-depth`.
- Runtime prerequisite: Node.js 22+ with the built-in WebSocket global.
- Required secrets: `DRO_LEARNING_TOKEN` (24+ characters) and `DRO_LIQUIDATION_INGEST_SECRET` (32+ characters). Never commit or log these values.
- Optional settings: `DRO_FUTURES_DEPTH_SYMBOLS` (1–20 symbols; defaults to BTCUSDT,ETHUSDT), `DRO_FUTURES_DEPTH_COLLECTOR_ID`, and `DRO_FUTURES_DEPTH_INGEST_URL`.
- The worker subscribes to Binance USD-M `@depth@100ms` combined streams, buffers updates while requesting a 1,000-level REST snapshot, and applies the sequence-aware synchronizer. Any sequence gap, malformed event, crossed book, stale stream, or snapshot failure closes the connection and restarts bootstrap from a fresh snapshot.
- Every 6 seconds it posts an HMAC-signed heartbeat. The server validates symbol allowlists, sequence status, receipt freshness, ordered top-of-book levels and non-crossed spread, then persists only the latest top 100 levels per side in `dro_futures_depth_books`.
- A `recovery_required` status is persisted with empty levels and null sequence/receipt values. The API must never reinterpret this as a healthy or empty market.
- The API endpoint is `POST /api/market/depth/ingest`; it requires the learning-write token, HMAC signature and `DATABASE_URL`. The authenticated read-only `GET /api/market/depth/ingest?symbol=BTCUSDT` reports persisted freshness and sequence health. The analysis cycle consumes only healthy, fresh, synchronized books; neither endpoint creates or authorizes orders.
- The worker is code-complete for CI validation but is not provisioned or running in Render. Production use requires an operator-created Background Worker, Node 22 runtime, private secrets and database connectivity. This repository change does not provision infrastructure, create charges or alter the production service.


### Futures depth consumption in analysis

- The analysis cycle reads the latest persisted book only for symbols in `DRO_FUTURES_DEPTH_SYMBOLS`. It applies the local book only when the collector heartbeat, connection state, sequence synchronization and local receipt age all pass the store health checks.
- The analysis adapter independently rechecks symbol identity, synchronization status, a maximum 5-second receipt age, sorted positive levels and a non-crossed spread before replacing the Futures order book.
- When applied, the synchronized local book becomes the Futures order book used by technical analysis, the analyst brain and liquidity analysis. The spread and book-imbalance fields are recomputed from that local book; trade flow and liquidation fields remain sourced from their existing Futures feeds.
- A separate `futures.orderbook` evidence record is emitted with the local receipt timestamp, sequence ID, top-of-book and aggregate displayed notional. Its evidence freshness budget is 5 seconds. The timestamp is local receipt time, not an exchange event timestamp.
- Missing, stale, disconnected or recovering depth receives no valid depth evidence and applies a small analysis-quality penalty. It never becomes a neutral or healthy book.
- Futures technical calculations now use Futures candles only. Spot candles and Spot order books are not substituted into Futures technical inputs. Spot remains an explicitly separate reference source.
- This is analysis-only integration. It does not create, authorize or execute exchange orders. Since the Worker is not running on Render yet, persisted live depth may be absent and this path remains fail-closed. Database-loaded levels are revalidated for finite positive quantities, ordering and non-crossed spread; stale or malformed persisted rows are excluded. Heartbeats older than the currently persisted heartbeat are rejected rather than falsely reported as saved.


## Stage 3 exit gate and Stage 4 entry

Stage 3 code and CI coverage for synchronized Futures depth are complete. The remaining operational exit gate is external: create and configure a Render Background Worker with Node.js 22, provide the required secrets through Render's secret manager, and verify persisted live heartbeats and recovery behavior. No worker is deployed by this repository change.

### Stage 4 — Testnet execution certification (initial slice)

- Exchange connection creation now requires an explicit `TESTNET` or `LIVE` environment. Missing or unknown values are rejected and never silently default to LIVE.
- Authenticated read-only preflight: `GET /api/exchanges/:id?op=preflight&symbols=BTCUSDT,ETHUSDT`.
- Preflight checks exchange connectivity, explicit Testnet environment, Futures account type, trading permission, symbol availability, perpetual contract status, USDT quote asset, price tick, quantity step/minimum and notional filters.
- Preflight always returns `executionAllowed: false`; it cannot create, authorize or submit an order. It is a certification report, not a Testnet order execution.
- Added a pure order-filter validator for Stage 4: MARKET uses `MARKET_LOT_SIZE`, LIMIT uses `LOT_SIZE`, and both validate min/max quantity, step alignment, minimum notional, and—where applicable—price tick/min/max. Market orders require a trustworthy reference price before notional can be certified. This validator is not yet wired to any live submission path.
- Next Stage 4 work: add an isolated, idempotent Testnet-only order harness; verify entry acknowledgements and partial fills; submit exchange-active stop/target protection; verify protection from exchange open orders; test partial close, fees, cancellation and restart reconciliation. Keep autonomous LIVE execution blocked until the full sequence is proven.


## Stage 4 — isolated Testnet order certification

- A separate POST /api/trading/testnet-certify endpoint is guarded by DRO_TESTNET_ORDER_HARNESS_ENABLED=true; it is disabled by default and is not the normal trading route.
- The endpoint accepts only an explicitly configured Binance USD-M Futures TESTNET connection, requires a successful read-only preflight and verified ONE_WAY position mode, and caps each certification entry at 100 USDT notional.
- Idempotency reservations use the existing unique (user_id, idempotency_key) key in trade_commands; deterministic exchange client order IDs prevent blind duplicate submissions after ambiguous network failures.
- The harness verifies exchange acknowledgement, cancels an unfilled entry remainder before protecting a partial fill, and requires both exchange-active STOP_MARKET and TAKE_PROFIT_MARKET close-position orders to appear in the exchange open-order list.
- Missing acknowledgements, unconfirmed cancellation, missing protection, and ambiguous submissions return reconciliation or unprotected states. They are never represented as successful protection.
- Trigger prices are checked against exchange PRICE_FILTER tick and bounds, and are rechecked against the actual average fill. Hedge mode is currently rejected; the harness supports only verified ONE_WAY mode.
- Unit tests use mocked exchange adapters. They do not submit real or Testnet orders. The endpoint remains disabled until an operator deliberately enables the server flag and deploys this branch.
- This is a certification harness, not permission to enable autonomous LIVE trading. The existing live-entry block remains in place.


### Stage 4 continuation — fees, partial closes and position reconciliation

- Binance Futures position mode is now read from the dedicated signed position-side-mode endpoint; the harness no longer assumes the account summary contains that field.
- Fill accounting validates trade IDs, quantity, price, quote quantity, commission and commission asset. Commissions remain grouped by asset; they are never incorrectly summed across BNB/USDT or other currencies.
- A 1000-row fills page is marked incomplete because it may be truncated; fee accounting is not marked complete until pagination is addressed.
- Binance order-fill retrieval now follows the `fromId` cursor across bounded pages (up to 20 pages of 1000 rows). It rejects repeated trade IDs, malformed pages, failed later-page requests, non-advancing cursors and page-cap exhaustion. The aggregator accepts a result as complete only when pagination explicitly finished and every fill passed validation; partial pages remain useful for diagnostics but cannot produce a complete fee result.
- A separate POST /api/trading/testnet-close endpoint is guarded by the same disabled-by-default Testnet server flag. It only accepts TESTNET Futures ONE_WAY positions, validates the requested close quantity against the exchange-reported signed position, and submits a MARKET reduceOnly order with a deterministic idempotency key.
- After submission it checks the exchange order status, retrieves execution fills, and compares the exchange-reported resulting position with the expected remaining quantity. If any verification fails, it persists RECONCILIATION_REQUIRED and never reports a successful close.
- The close endpoint caps the requested close notional at 100 USDT. It does not create LIVE orders, and unit-level planners/accounting tests use synthetic data only.\n- Both order-submission routes enforce actual streamed JSON body byte limits, including requests without a Content-Length header.
- These endpoints are not deployed or enabled in production. Testnet execution still requires deliberate operator enablement and credentials stored in Render's secret manager.


### Stage 4 continuation — read-only restart reconciliation

- Added authenticated `GET /api/trading/testnet-reconcile` to inspect unresolved Testnet harness and partial-close commands after a process restart or network interruption.
- The endpoint is read-only: it loads the user's unresolved local command records, checks deterministic client order IDs against the configured TESTNET Futures exchange, inspects open orders and current positions, and reports incomplete lookups as unresolved.
- It never submits, cancels, or modifies an exchange order, and it does not automatically rewrite local command state. A complete observation is labeled `OBSERVATIONS_COMPLETE_REVIEW_REQUIRED`, not silently promoted to a successful trade state.
- The endpoint is capped at 50 oldest unresolved commands per request and is rate-limited. LIVE and Spot connections are rejected.
- Restart reconciliation now also performs a read-only paginated execution-fill lookup for a found entry or partial-close order. It reports quantity, weighted average, realized PnL and per-asset commissions, cross-checks the exchange order status, and leaves missing or inconsistent pages incomplete. It does not alter the local command or submit/cancel orders.
- Before a certification entry, the route now requires a fresh, valid exchange snapshot showing zero position and no resting orders for that symbol; missing or malformed snapshots fail closed.\n- Protection verification in the entry harness now requires the correct opposite exit side, explicit ONE_WAY `positionSide=BOTH`, active order status, matching deterministic client order ID, `closePosition=true`, `workingType=MARK_PRICE`, and the exact planned stop/target trigger price within a strict numeric tolerance; a matching type/ID alone is insufficient.\n- Restart reconciliation persists and rechecks the expected trigger prices and working type, so stale records without those expected values remain unresolved rather than being treated as protected.
- If an entry has a positive executed quantity but the exchange does not provide a valid average fill price, the harness stops for reconciliation instead of using the pre-submit ticker/reference price to validate stop and target levels.
- After both protective orders are confirmed exchange-active, the harness retrieves Binance execution fills and reports weighted average price, executed quantity, realized PnL and commissions grouped by commission asset. It cross-checks the fill quantity and weighted price against the acknowledged order values. Missing, truncated (1000-row), malformed or inconsistent fill data remains explicitly incomplete; it never becomes a zero-fee result and does not delay protection submission.
- These checks are covered by mocked tests only. No exchange order was submitted during development, and no production deployment or Testnet execution was performed.
- This is a recovery inspection surface, not a fully automated reconciliation engine. Operator review and subsequent verified state transitions remain required; no LIVE execution is enabled.

## Stage 4 — implementation exit review (2026-12-15)

The Stage 4 repository implementation is complete for the isolated Binance USD-M Futures Testnet certification path. The following code-level gates are present:

- Explicit exchange environment selection; the certification and partial-close routes reject LIVE and Spot accounts.
- Read-only Testnet preflight, a fresh flat-symbol/no-resting-orders gate, and exchange filter validation before the certification harness can submit an order.
- Durable idempotency reservation and deterministic client order IDs; ambiguous entry submission is recovered by lookup and is never blindly resubmitted.
- Entry acknowledgement validation, remainder cancellation verification, actual-fill-based trigger validation, and exchange-side stop/target verification including exact trigger price and MARK_PRICE working type.
- Fill pagination with bounded cursors, fill integrity checks, weighted execution accounting and per-asset commissions.
- Reduce-only partial close with exchange-position bounds, idempotency, post-close position verification and unresolved-state handling.
- Read-only restart reconciliation of order IDs, open orders, positions and paginated fills.
- Reconciliation distinguishes Binance's definitive order-not-found error (-2013) from transport/auth/rate-limit/server failures. Both remain unresolved and neither authorizes an automatic retry.
- Partial-close reconciliation evaluates the expected opposite order direction against the remaining signed position, avoiding false position-side mismatch reports.
- Unit tests cover the pure harness, filters, fill accounting/pagination, partial-close planning and reconciliation. The tests use mocked exchange responses; no real exchange orders were sent.

### Stage 4 operational sign-off — still required

The implementation exit above does not certify the live exchange environment. Before any operator considers this path operationally certified:

1. Configure a dedicated Binance USD-M Futures Testnet API credential in the server secret manager. Do not use a LIVE key or paste secrets into chat or source control.
2. Confirm the deployed service is running the reviewed integration commit and that the harness flag is disabled except during a supervised Testnet session.
3. Run a small, supervised Testnet certification and verify the entry, exchange-visible stop and target, fills/fees, partial close, and remaining position directly against Binance.
4. Exercise a controlled network interruption and verify reconciliation returns a conclusive observation only when order status, open orders, position and fill accounting agree.
5. Record the operator's Testnet evidence and disable the harness flag again after the test.

Until these external checks are performed, Stage 4 is **code- and CI-complete, but not operationally signed off**. The Testnet harness remains disabled by default, the LIVE execution path remains blocked, and no autonomous LIVE trading is authorized by this work.

