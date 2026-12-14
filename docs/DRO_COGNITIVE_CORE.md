# DRO Cognitive Core — Architecture Contract

## Purpose
The Cognitive Core is the evidence and decision-governance layer shared by all 33 specialist roles. It is not another directional indicator and does not replace market, risk, execution or memory modules.

## Pipeline
1. Source adapters acquire Futures-first market data and attach source identity, symbol, timeframe, source observation time, receive time, units and provenance.
2. Evidence Registry validates shape, finite values, symbol alignment, timestamps, freshness budgets, numeric bounds and duplicates. Invalid evidence is quarantined, never silently converted to zero.
3. A versioned evidence packet records stable evidence IDs, per-record status, quality, coverage and reasons.
4. Each analyst declares required and optional evidence keys, freshness budgets, calculation version and an explicit NO_DATA path.
5. Evidence-family aggregation combines correlated specialists within a family before cross-family consensus. One source fact must not gain extra voting power because several analysts reuse it.
6. Critic creates falsifiable counter-theses, assumptions, alternative explanations and invalidation triggers.
7. Verifier independently checks evidence integrity, analyst contract compliance, score bounds, duplicate use and decision consistency.
8. Risk governor evaluates the proposal against critical-feed availability, exposure, invalidation, exchange protection and execution constraints.
9. Decision packet records action or abstention, evidence IDs, family contributions, dissent, critic challenges, verifier findings, risk gates and version hashes.
10. Outcome loop evaluates matured forecasts against fixed horizons and market paths, including execution costs and provenance.

## Evidence status semantics
- VALID: timestamped, fresh, finite, structurally usable and source healthy.
- DEGRADED: usable for context but down-weighted; cannot satisfy a critical dependency.
- MISSING: absent or source down.
- STALE: older than configured freshness budget.
- INVALID: malformed, non-finite, wrong symbol, future-dated or outside configured bounds.
- DUPLICATE: repeated evidence identity/payload, excluded from aggregation.

A missing or invalid critical dependency blocks a decision. Prefer NO_DATA or NO_TRADE over fabricated certainty.

## Specialist contract required for all 33 roles
Each specialist declares a stable ID and calculation version; required and optional evidence keys; freshness limits; feature transformation and bounded score; VALID, DEGRADED or NO_DATA status; evidence IDs for every directional claim; conflicts, assumptions and invalidation conditions; confidence calibration version and outcome horizon.

Critic, Verifier and Consensus are governance/meta-roles, not extra independent market votes.

## Phased implementation
### Phase A — Evidence foundation (implemented on integration branch)
Typed evidence contract and registry; explicit provider identity; source-health enum validation; local receipt and source-observation timestamp validation; freshness, null/NaN, symbol, timestamp, bounds and duplicate checks; empty-packet blocking; required-dependency blocking and regression tests. The registry is wired into the main intelligence-cycle decision orchestration on the integration branch; production deployment remains unchanged.

### Phase B — Market adapters
Emit source timestamps and provenance per Futures/Spot feed; validate HTTP-200 payloads before marking healthy; add synchronized depth sequence and trade-flow stream health; connect historical funding/OI and liquidation streams.

### Phase C — 33 analyst contracts
Declare dependency manifests for all roles; replace shared-feature voting with evidence-ID-backed outputs; enforce per-role NO_DATA, score bounds and calculation versions; separate evidence families and remove duplicated source influence.

### Phase D — Governance
Family-balanced consensus; adversarial critic challenge packets; independent verifier with veto reasons; risk governor consumes only verified decision packets.

### Phase E — Learning and validation
Fixed-horizon OHLC path outcomes, fees, slippage, funding and execution provenance; out-of-sample calibration and walk-forward evaluation; Paper/Testnet validation before live execution approval.

## Release boundary
This foundation does not activate autonomous trading, change production deployment, or claim profitability. The integration branch remains isolated until CI, runtime, Testnet and explicit release approvals are complete.


## Runtime integration — December 2026

The first runtime adapter is now connected to `lib/intelligence-loop.ts`.

- The cycle builds an evidence packet from closed Binance USD-M Futures candles and timestamped recent Futures trades.
- The adapter deliberately does **not** invent observation timestamps for ticker price, order-book snapshots, funding snapshots or point-in-time open interest. Those feeds remain unavailable to evidence-dependent roles until their source timestamps / stream semantics are reliable.
- RSS headlines are tagged `DEGRADED` and are not accepted as verified-news evidence.
- Every analyst is checked against its declared required evidence. If any required item is not `VALID`, the opinion is converted to `NO_DATA`, score/confidence are zeroed, and it is excluded from memory prediction writes and family voting.
- Family-balanced consensus now operates on evidence-eligible analysts in the main intelligence cycle.
- Critic requires at least three distinct provider identities, not merely three endpoints from one exchange. The current Binance-only market adapter therefore cannot independently satisfy this gate; this is intentional until genuinely separate validated providers are integrated.
- The governed decision packet is returned as `cognitiveCore` with evidence records, decision, readiness counts and abstention details. It gates the directional trade plan but never submits an order.

This is a conservative first integration. It can increase `NO TRADE` frequency until separate market-data providers, synchronized order-book timestamps, historical OI/funding, verified news and liquidation streams are connected. Do not weaken the gate to make signals appear more often.


## Evidence Registry hardening — 14 December 2026

- `providerId` is mandatory. The registry never infers provider independence from endpoint labels.
- Source health must be one of `healthy`, `degraded` or `down`; unknown values are invalid rather than implicitly healthy.
- Both source observation time and local receipt time must parse successfully. Invalid receipt time is not replaced with the current clock.
- Evidence identity and duplicate detection include provider, timeframe and unit so separate provider observations or timeframe-scoped measurements are not collapsed incorrectly.
- An empty evidence packet is `BLOCKED`, even when the caller supplied no explicit required-key list.
- RSS rows retain an explicit normalized publisher identity but remain `DEGRADED` until publisher/body verification and corroboration are implemented.
- Latest regression coverage includes missing provider, invalid health label, malformed receipt time, empty packet and timeframe/unit-aware deduplication.

- The Futures open-interest REST adapter now preserves only the exchange-provided observation timestamp; missing or malformed timestamps remain `null` rather than being replaced with local `Date.now()`. Regression tests cover valid, absent and malformed payloads.

## Decision-time freshness and analyst-specific budgets — 14 December 2026

- Evidence age is measured against the decision packet's `nowMs`, not merely the time the adapter received the response. A recently received but already old observation is therefore marked STALE.
- Local receipt timestamps implausibly ahead of packet creation time are INVALID. Invalid receipt timestamps remain null in the record rather than being replaced with a synthetic timestamp.
- Each specialist's declared `maxAgeMs` is enforced when its required evidence is checked. A candle may be acceptable for a slower-horizon analyst while being too old for a fast-horizon analyst; the shared packet freshness threshold cannot silently override the stricter contract.
- Regression tests cover delayed decision processing, future receipt timestamps and different freshness budgets for Trend versus Swing.


## Independent venue validation — 14 December 2026

The first multi-provider adapter increment implements Coinbase Exchange and Kraken public OHLC parsers as independent USD-quoted Spot reference venues. Both live fetches are DISABLED by default and remain disabled until the required written data-use permission references are configured server-side.

- Coinbase candle rows are parsed using the exchange field order; Kraken's result envelope is unwrapped and its final still-forming OHLC row is excluded.
- Both parsers reject malformed timestamps, non-finite/non-positive prices, negative volume, invalid OHLC ranges and candles that have not closed at decision time.
- The adapter records each venue under its own provider identity, source endpoint, exchange observation time, local receipt time, quote currency, market type and provenance.
- These records are explicitly USD_reference_spot_candle. They are not relabeled as Binance Futures data and are never substituted for Futures execution prices.
- The Cognitive Core can see three distinct venue identities only after Binance Futures, Coinbase Spot and Kraken Spot feeds are both licensed for this AI/external-display use and healthy. Without the required permission references, no requests are sent to Coinbase or Kraken and the source-diversity gate continues to veto directional approval.
- Two independent USD Spot reference venues that disagree by more than 2.00% trigger the high-severity CROSS_VENUE_PRICE_DIVERGENCE critic challenge and veto.
- Independent venue requests are cached for 10 seconds and concurrent requests for the same symbol/timeframe are deduplicated to reduce rate-limit pressure. Evidence freshness is still measured from the exchange candle close timestamp, not from cache receipt time.
- Coinbase activation requires the server-only environment variable DRO_COINBASE_AI_AND_EXTERNAL_DISPLAY_LICENSE_REFERENCE, which must refer to written permission covering AI processing, derived analytics and external display. Kraken activation requires DRO_KRAKEN_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE. A non-empty value is an operator attestation, not a substitute for actually obtaining and reviewing the provider agreement.

The first supported reference timeframes are 1m, 5m, 15m, 1h and 1d. Symbols must have a USDT quote on the requested instrument; reference feeds are mapped to the corresponding USD product/pair. Unsupported pairs/timeframes remain unavailable rather than being approximated.

Coinbase's published Market Data Terms restrict third-party display/redistribution of data and derived works and prohibit using its data to develop, validate or improve AI systems absent express written consent. Kraken's API Center says prior permission is required for certain non-personal commercial uses of public endpoint data. Therefore these integrations remain disabled unless the applicable written permissions are obtained and confirmed. This is cross-venue validation, not yet full independent multi-source Futures coverage. Funding, OI history, synchronized order books, liquidations and verified news remain separate work items.
