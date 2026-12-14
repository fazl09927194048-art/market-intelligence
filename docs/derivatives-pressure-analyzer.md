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
