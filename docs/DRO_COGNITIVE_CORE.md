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
### Phase A — Evidence foundation
Typed evidence contract and registry; freshness, null/NaN, symbol, timestamp, bounds and duplicate checks; required-dependency blocking and tests. This foundation is not yet wired into production decision orchestration.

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
