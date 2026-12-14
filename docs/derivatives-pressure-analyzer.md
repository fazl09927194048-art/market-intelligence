# DRO Derivatives Pressure Analyzer

`analyzeDerivativesPressure` is a deterministic, fail-closed context analyzer. It is not a strategy executor, a probability model, or a replacement for the Cognitive Core's evidence and risk gates.

## Inputs and guardrails

- Recent 5-minute open-interest observations: at least two fresh points, no more than 15 minutes apart.
- Funding: latest validated observation no older than 24 hours.
- Liquidations: observed force-order snapshots for the symbol, plus a connected collector heartbeat no older than 90 seconds, queue below 15,000 and a recent event no older than 30 minutes.
- Price change and taker buy/sell ratio must be supplied from a synchronized market window.
- Symbol isolation and timestamp/value validation are enforced in the analyzer.

A missing required input forces `NO_TRADE`. No event in the throttled Binance force-order stream is never interpreted as zero liquidations. This stream is an incomplete lower-bound snapshot, not a complete liquidation tape.

## Heuristic context rules

A long recovery candidate requires OI expansion of at least 0.5%, positive funding at or above 0.05%, long-liquidation notional dominance of at least 35%, positive price change, and taker buy/sell ratio above 1.05.

A short fade candidate requires OI expansion of at least 0.5%, negative funding at or below -0.05%, short-liquidation notional dominance of at least 35%, negative price change, and taker buy/sell ratio below 0.95.

These thresholds are initial research heuristics, not fitted parameters. The 0–100 pressure score is an alignment score, not a win probability, expected return, or calibrated confidence. The report always sets directional approval and live order creation to false and lists confirmations still required from independent feeds, price structure, order book, and risk controls.

## Before strategy integration

1. Add durable collector-health heartbeats and per-symbol coverage records.
2. Connect stored OI, funding and liquidation loaders with interval coverage checks.
3. Validate synchronized spot/futures price and taker-flow windows.
4. Evaluate thresholds on chronological train/validation/test data with realistic fees, slippage and funding.
5. Keep test-set results reporting-only and require the existing risk/execution gates before any paper or live order path.


## Unified persisted-evidence snapshot API

The authenticated endpoint `POST /api/market/derivatives-pressure` accepts a JSON
object containing a Futures `symbol` and returns a research-only derivatives snapshot.
It requires the existing DRO learning access token and `DATABASE_URL`; it does not
require an external AI provider key and cannot submit exchange orders.

The snapshot service loads all evidence from the server-side archive in parallel:

- 5m open-interest observations and their ingestion-receipt coverage for the recent 20m.
- Funding events and receipt coverage for the recent 24h.
- Observed force-order snapshots for the recent 30m.
- Per-symbol persisted collector heartbeat and last-observed-event health.
- Three contiguous, fully closed 5m Futures candles for synchronized price change and
  taker buy/sell quote-volume ratio.

Open-interest and funding inputs are withheld from the analyzer unless their requested
archive windows have unbroken ingestion-receipt coverage. Candle-derived price and taker
flow are withheld if bars are stale, forming, non-contiguous, malformed, or have no
sell-side quote volume. Collector health must be persisted, fresh, connected, and below
the queue safety threshold. These conditions force the analyzer to abstain rather than
manufacture missing inputs.

Coverage receipts indicate that a collection request was archived; they do not prove
that the exchange emitted a point for every interval. Binance may omit open-interest
periods with no trades. Funding history is event-based. Liquidation force-order data
remains throttled snapshots and is always marked as incomplete historical coverage.
The endpoint therefore reports source health and coverage metadata separately from the
heuristic pressure score. A `SETUP_CANDIDATE` is still not directional approval, a
calibrated win probability, or an executable trade.


## Cognitive decision governance adapter

The derivatives-pressure gate is a veto-only adapter used by the Cognitive Decision Packet.
When a snapshot is attached to a directional proposal, it must be fresh (default 90 seconds),
match the decision symbol, contain no missing required evidence, report
`SETUP_CANDIDATE`, and have a bias matching the proposed direction. Otherwise the
directional proposal is forced to `NO_TRADE` and the veto reason is recorded in the packet.

A passing snapshot is only corroborating context. It does not set directional approval,
bypass the Critic/Verifier/scenario checks, or create orders. If no derivatives snapshot
is attached, this adapter reports `NOT_PROVIDED`; existing decision behavior is preserved
until the caller explicitly wires the persisted snapshot into the decision cycle.


## Derivatives evidence for specialist analysts

The intelligence cycle now loads the persisted derivatives snapshot before building the
Evidence Registry packet. It adds separate source-timestamped records for:

- `futures.funding`: persisted Binance funding observations; analyst freshness is 9 hours
  to accommodate the exchange's funding cadence while remaining bounded.
- `futures.open_interest_history`: persisted 5m OI observations; analyst freshness is 10 minutes.
- `futures.liquidations`: recent per-symbol collector-backed forceOrder snapshots; freshness
  is 30 minutes and provenance explicitly marks the feed as throttled/incomplete.

The Futures, Funding, OI and Liquidation specialist contracts consume only their required
evidence keys. Missing, stale, wrong-symbol or invalid records make the relevant specialist
`NO_DATA`, with neutral direction and zero score. A current funding observation is not
fabricated from the live ticker, and liquidation snapshots are never described as complete
historical coverage.
