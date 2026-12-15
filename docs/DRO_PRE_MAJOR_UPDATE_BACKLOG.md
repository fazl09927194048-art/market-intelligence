# DRO Pre-Major-Update Release Readiness Backlog

Audit date: 2026-12-14
Repository: `fazl09927194048-art/market-intelligence`
Integration branch: `integration/dro-site-completion`
Latest audited implementation commit: `7679f249277655de4e3b33ed18d45424be8c69a7`
Production Render branch: `feature/dro-chat-workspace`
Production commit: `f719ca27b9fc2d6b3a4fe3065c47f51491ba5606`

This is a pre-release inventory, not a declaration that all items are implemented or production-ready. Preserve existing behavior; do not delete or replace features with mock behavior. Production deploy, PR merge, live-trading enablement and paid infrastructure remain separate explicit approvals.

## Superseding verification addendum — 2026-12-15 19:18 UTC+03:30

This addendum supersedes older status statements below where they conflict with the current branch state.

- Current integration head: `01d55383f5f9d8936c193406022e098ee4395427`.
- Latest CI for this exact head: successful; the PR-triggered run completed with its `build` job successful. Run: https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49565083165.
- PR #5 remains open, Draft, and unmerged. No production deploy or exchange order was performed.
- PR #5 currently changes 195 files. Relative to `main`, the branch is diverged: 780 commits ahead and 19 behind at audit time. A fresh merge-base/conflict review is mandatory before release integration.
- PR #2 and PR #3 remain open and unmerged. PR #5 overlaps PR #2 in six files (Android Gradle, accessibility service, WebRTC service, phone-control WebRTC API, phone-control page, phone-control library) and overlaps PR #3 in twelve files (Android Gradle/accessibility plus trading order/close, watchlist, app shell/CSS, exchange adapter, market, shared watchlist, trade command and lifecycle). PR #2 and PR #3 also overlap each other in Android Gradle and the accessibility service. These must be reconciled deliberately; do not merge by assuming PR #5 contains their latest changes.
- Stage 4 implementation is code- and CI-complete for the isolated Binance USD-M Futures Testnet path, including the latest flat-symbol gate, exact stop/target trigger verification, MARK_PRICE working type, paginated fill checks, partial-close accounting, restart inspection, and bounded request bodies. Operational Testnet sign-off is still outstanding; all exchange tests so far use mocks.
- The current published release still contains only `dro-extension.zip` and `SHA256SUMS.txt`; it does not contain the APK referenced by Settings. The APK download link is therefore not release-verified and must be fixed only after a real APK is built, signed, installed and published.
- Settings audit remains open. The analysis preferences are persisted and consumed, but tracked-symbol input, trading-profile selectors, several security/diagnostic toggles and diagnostic actions are currently presentation-only or inert. They must be wired to real backend behavior or explicitly labeled informational/disabled; no fake success state should remain.
- Render production remains on `feature/dro-chat-workspace`; the integration branch has not been deployed. The Futures depth collector worker is code/CI-tested but not provisioned or running because Render previously rejected paid resource creation pending billing setup. No live heartbeat has been verified.

### Updated pre-update execution order
1. Reconcile integration with the 19-commit mainline divergence and review the full merge candidate; preserve PR #2/#3 changes in overlapping Android, phone-control, trading and watchlist files.
2. Finish Settings consumer audit and remove/disable inert controls; verify the APK release asset before exposing its download link.
3. Run browser/API end-to-end checks on the exact candidate (Persian/English, chat continuity, provider-free and vision modes, chart upload/Deep Scan, Settings persistence, mobile upload/camera, watchlist, phone-control pairing).
4. Verify production DB schema/migration compatibility, environment-variable presence by key name only, backup and rollback plan.
5. Complete supervised Binance Testnet certification and record exchange-side evidence; keep the harness disabled outside the supervised session and keep LIVE trading blocked.
6. Provision the depth worker only after Render billing is resolved and explicit cost approval is reconfirmed; then verify heartbeat, sequence-gap recovery and ingestion in the database.
7. Build/sign/install/publish the Android APK and validate the actual release link.
8. Run final CI on the exact merge candidate. Merge and production deployment remain separate explicit approvals.

## Verified release facts

- PR #5 (`integration/dro-site-completion` → `main`) is open and Draft; not merged.
- Latest audited implementation commit `a06af96` passed push and PR CI: npm install, 226 tests, TypeScript typecheck, production build and local runtime smoke tests. Runs:
  - https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49375946617
  - https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49375969712
- Render service `market-intelligence` is configured to auto-deploy from `feature/dro-chat-workspace`, not the integration branch. Its latest Live deploy is commit `f719ca27` (2026-11-08). The integration branch has not been deployed.
- Integration commit `5298714` passed CI run [49380419429](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49380419429): 232 tests passed, 0 failed; TypeScript, production build and DRO chat/image-scan smoke tests passed. This is branch CI, not a production deployment.
- Latest router-hardening commit `7679f24` passed CI run [49482514169](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49482514169): 233 tests passed, 0 failed; TypeScript, production build and DRO chat/image-scan smoke tests passed. The router now deduplicates correlated strategy families before directional selection, records correlated alternatives, exposes the correlation-adjusted policy, and preserves invalid risk values for fail-closed validation in the intelligence loop. This is branch CI, not a production deployment.
- Adaptive strategy routing now rejects invalid numeric context (risk score, RSI, order-book imbalance, funding rate and OI percentage) with `NO_TRADE`; missing OI percentage blocks only the OI-dependent candidate. Evidence-ready opposing strategies within an 8-point score margin now cause an explicit abstention rather than silently selecting one direction. Historical validation remains symbol/regime/timeframe-specific, shrunk for sample size, and test-set metrics are excluded from selection.
- Settings now persist analysis preferences in the browser and pass validated, allow-listed preferences into chart Deep Scan and DRO chat generation context. These are analysis/presentation preferences; they do not disable or weaken core evidence, source-diversity, risk, or NO_TRADE gates. Other Settings controls still require a full audit.
- PR #2 (`fix/phone-control-webrtc-v2`) is open/Draft and unmerged.
- PR #3 (`feature/dro-digital-lab-v1`) is open, not Draft, and unmerged.
- The only published GitHub release found is `dro-latest`, named “DRO Browser Extension — Latest”, with `dro-extension.zip` and `SHA256SUMS.txt`; it contains no APK. Settings currently links to `xXx-DRO-latest/xXx-DRO.apk`. APK release/link workflow must be reconciled before public release.
- The old `docs/DRO_BRAIN_AUDIT.md` is dated 2026-12-12 and contains findings that later integration work has partly addressed. It must be refreshed against current code and runtime before using its percentages or remaining-work list as current truth.

## P0 — Must complete before a major website update

### A. Release integration and regression control
- [ ] Reconcile PR #5 with current `main`; review complete diff and merge conflicts.
- [ ] Reconcile overlapping changes in PR #2 and PR #3 with PR #5 before merging any of them. Avoid overwriting Android or phone-control work.
- [ ] Run CI on the exact final merge candidate and verify npm tests, TypeScript, production build and Android builds independently.
- [ ] Verify Render environment-variable presence by key name only; never expose or copy secret values.
- [ ] Confirm database migrations/schema compatibility and backup/rollback plan.
- [ ] Deploy only after explicit release approval; verify live health, key routes and logs after deployment.

### B. DRO chat, image scan and core UX
- [x] Code-audit `/api/chat` and `/dro`: Persian/English paths, internal provider-free fallback, request validation, response contract and history flow reviewed. Live browser/API smoke tests remain pending.
- [x] Shared chart-image preprocessing now validates PNG/JPEG/WebP, bounds input size, resizes and compresses to an API-safe payload; AI workspace, full-page DRO chat and dedicated Image Scanner use it.
- [x] Image Scanner API now enforces the actual streamed request-body limit (not only Content-Length), rejects malformed image data URLs with 400 and oversized requests with 413.
- [x] Screenshot-derived visible prices are no longer injected as a `verified` browser quote; the image pipeline keeps them as visual evidence and independently runs the market intelligence cycle.
- [x] Intelligence-cycle cache keys now fingerprint the full relevant chart-vision evidence to prevent different screenshots from reusing a stale vision-derived cycle.
- [x] Directional chart-vision influence now requires `available=true`, confidence ≥55, visual quality ≥50, bullish/bearish direction and fewer than four unresolved uncertainties; shared gating is covered by five unit tests.
- [x] Deep Scan UI now displays the image-only candidate plan separately from the final DRO plan and reports eligible analysts separately from total analyst reports/NO_DATA.
- [x] Explicit empty client history now means “new chat”; the server resumes persisted history only when a client omits the history field.
- [x] Provider-free Persian greeting/help requests now have a deterministic fast path that does not depend on live market feeds or an external chat API key; CI verified the greeting response with chat and vision keys explicitly blank.
- [x] CI now starts the built Next.js server and smoke-tests `/dro`, `/api/chat` health, a Persian provider-free greeting, empty chat payload validation and malformed image-scan payload rejection.
- [x] Deep Scan route mapping verified: AI workspace sends the uploaded chart to `/api/chat`, which calls chart vision, the central intelligence cycle and specialist analyst brain; the response exposes image status, uncertainty, specialist coverage, consensus, risk and invalidation.
- [ ] Run live end-to-end tests for Persian/English, multi-turn follow-up, provider-free mode, Vision configured/unconfigured, malformed/large images and Deep Scan. No live runtime claim until tested.
- [ ] Confirm upload/scan controls remain visible and usable on supported mobile browsers and test camera/gallery selection.
- [ ] Test conversation persistence, clear/new-chat, reload and symbol/timeframe context against a running deployment.

- [ ] Complete the audit of every visible Settings control. Analysis depth, forecast horizon, scan mode and selected intelligence/chart preferences now persist and are passed to analysis/chat generation as scoped preferences. Remaining controls (including tracked symbols, trading profile and security display toggles) still need consumer-level verification and should be wired or clearly marked informational/disabled; preferences must never weaken safety gates.
- [ ] Replace the Settings APK download URL with a verified release asset; verify the asset can actually be downloaded and installed.

### C. Futures data and Cognitive Core
- [ ] Validate every market adapter against live responses, including HTTP-200 empty/null payloads, malformed rows, stale timestamps, rate limits and provider outages.
- [ ] Add/verify synchronized Futures depth stream with sequence-gap recovery and timestamped trade-flow aggregates. Current order-book REST snapshots are not equivalent to a synchronized depth stream.
- [ ] Connect and validate multiple independent Futures data sources. Coinbase/Kraken Spot reference feeds remain disabled pending actual written data-use permission; permission-reference environment strings are operator attestations, not legal permission.
- [ ] Verify source diversity gate behavior under healthy, degraded, duplicate and conflicting providers. Do not weaken the three-distinct-provider veto to increase signal frequency.
- [ ] Complete cross-venue divergence handling and ensure Spot references never become Futures execution prices.
- [ ] Verify all 33 analyst roles have unique evidence contracts, correct NO_DATA behavior, provenance and non-duplicated evidence-family weighting.
- [ ] Review Critic challenge packets and Verifier findings for real falsifiable challenges, timestamp/source consistency and veto reasons.
- [ ] Verify scenario/confidence calibration is described honestly; heuristic scores must not be presented as win probabilities.

### D. Historical data, learning and strategy selection
- [ ] Confirm production PostgreSQL schema, migrations, retention and scheduled archive ingestion for Futures candles, OI and Funding.
- [ ] Wire timestamp-aligned historical OI features into eligible analyst/strategy contracts, with explicit missing-observation vetoes. OI archive currently validates and stores observations but documentation says it is not yet used to qualify/rank OI-dependent strategy families.
- [ ] Verify Funding archive coverage and funding-aware PnL end-to-end on representative long/short trades and missing-coverage cases.
- [ ] Operate the liquidation collector on a durable persistent disk; verify heartbeat, reconnects, capture gaps, symbol coverage, retention and ingestion acknowledgements. The spool code exists, but no live collector heartbeat/worker deployment has been verified. ForceOrder data are throttled snapshots, not complete liquidation history.
- [ ] Wire scheduled coverage monitoring/backfills for OI and Funding; alert on stale/missing archives.
- [ ] Persist reproducible per-variant results with immutable dataset fingerprints and run IDs.
- [ ] Connect the adaptive router to validated per-variant results for the exact symbol/timeframe/regime. The 512 catalogue entries are parameter configurations, not 512 unique strategy concepts; no “best strategy” claim until validation and independent TEST review are complete.
- [ ] Finish independent TEST review and realistic fill/spread/partial-fill/fee-tier models. Keep TEST outcomes reporting-only.
- [ ] Verify analyst-memory persistence/hydration errors are observable and do not silently fall back to process-only history.
- [ ] Verify scheduled forecast evaluation and outcome learning run continuously in production; an API route alone is not proof of a scheduler.
- [ ] Unify prediction, analyst-memory, forecast-snapshot and trade-outcome pathways with exact horizons, OHLC path, fees, funding and execution provenance.

### E. Trading safety and exchange execution
- [ ] Keep `FLI_LIVE_TRADING_ENABLED` disabled.
- [ ] Complete Binance Testnet scenarios for entry, stop/TP protection placement and verification, partial fills, rejected protection, close/partial close, fees, position-side handling, reduce-only semantics and reconciliation.
- [ ] Complete the CONFIRM-mode preview-to-confirm-to-submit workflow only after the above tests; README currently says CONFIRM is preview-only.
- [ ] Complete Futures protection/stop adjustment and Binance Hedge Mode auto-close with correct `positionSide` and `reduceOnly` semantics.
- [ ] Verify exchange state is the source of truth; detect unprotected positions, stale local state and reconciliation-required states.
- [ ] Verify emergency stop and risk-limit behavior through integration tests and controlled Testnet runs.

### F. Android and Phone Control
- [ ] Reconcile PR #2 and PR #3 with PR #5; both remain unmerged.
- [ ] Build debug and release APK/AAB from the final merged source; verify package ID, version, signing, checksum and installation on a real Android device.
- [ ] End-to-end test pairing, trusted device/session, TURN/STUN, WebRTC in portrait and landscape, reconnect/ICE restart, live video, command acknowledgements, Back/Home/Recent, tap/swipe/scroll and emergency disconnect.
- [ ] Implement and test screenshot capture; current `/phone-control` UI explicitly shows “SCREENSHOT · COMING SOON”.
- [ ] Verify Android Chat, Settings and shared watchlist sync from PR #3, including PostgreSQL persistence and no-database fallback.
- [ ] Verify accessibility permissions and user-consent boundaries; no hidden or unapproved control.
- [ ] Publish a real APK release asset and fix all download links. Do not call the Android release complete while the release contains only the browser extension.

## P1 — High-value work after P0
- [ ] Improve regime detection with historical ATR percentiles, ADX, volatility clustering and robust multi-timeframe state.
- [ ] Add real cross-asset correlation, BTC dominance, market breadth and altcoin relative strength.
- [ ] Add verified news-body/event extraction, publisher identity, corroboration, multilingual coverage and deduplication.
- [ ] Add on-chain flows/entity/whale activity only after a validated licensed source is selected.
- [ ] Add a DRO Brain dashboard with source freshness, analyst evidence, family consensus, critic challenges, verifier findings and invalidation codes.
- [ ] Publish reproducible benchmark reports by symbol, timeframe and regime.
- [ ] Run long-duration Paper and shadow-mode reports with complete net PnL and risk metrics.
- [ ] Version rule releases with dataset fingerprints, rollback and audit history.

## P2 — Product polish and release verification
- [ ] Verify PWA installability, manifest, icons, offline behavior and mobile layout on supported browsers.
- [ ] Audit navigation and all routes for 404s, hydration errors, console errors and API failures.
- [ ] Verify bilingual Persian/English layouts, RTL/LTR, accessibility and responsive behavior.
- [ ] Verify diagnostics show actual backend state rather than hard-coded “LIVE” labels.
- [ ] Check security headers, auth/session expiry, rate limits, CSRF/origin boundaries and secret handling.
- [ ] Verify privacy-safe logs and remove any accidental sensitive payloads.

## Release gate

A major website update is ready only when:
1. The final candidate is merged only after review and all required CI checks pass.
2. Chat, image scan, Deep Scan, dashboard, Settings, market APIs and mobile routes pass end-to-end smoke tests.
3. Data-source and learning limitations are visible and do not generate fabricated evidence.
4. Android APK links point to a real, tested release asset.
5. Trading remains safely gated; Testnet validation is complete before any live-trading approval.
6. Render deployment is verified against the intended commit, with health/log checks and rollback plan.
7. User explicitly approves production deployment. Live trading and paid infrastructure require separate approval.

### Follow-up implementation notes — 2026-12-15

- Settings no longer presents the unconnected market-source selector, fake security checkboxes, unpersisted tracked-symbol editor, unconnected trading-profile selectors, or fake diagnostic success action as working controls. These are now clearly read-only or explicitly unavailable until backed by real services.
- The unverified APK download URL was removed from Settings and replaced with an explicit “APK RELEASE NOT PUBLISHED” state. Restore a download link only after a real signed APK asset is published and installation is verified.
- Commits: Settings read-only cleanup `9c834222ff93f98f58ddf2e0603a4f89f8491e02`; APK link correction `0a4bf5b523056f22660e46f87e4a1ce5ab6da8bd`.
- CI for `0a4bf5b` was queued at the time of this note; do not treat these latest UI changes as validated until the exact-head CI run completes successfully.


## Branch reconciliation audit — 2026-12-15 19:25 UTC+03:30

This is the latest branch/PR audit and supersedes earlier branch counts and PR mergeability notes above.

### Exact GitHub state

- Integration branch head: `7121675d0aa5d9f349b4439572210656e2f57bff`.
- CI for that exact head: completed successfully (run `49581454990`).
- PR #5: open, Draft, unmerged; head `7121675d0aa5d9f349b4439572210656e2f57bff`; GitHub currently reports `mergeable=true`.
- PR #2: open, Draft, unmerged; head `f313f650e6a4b81d0c6ed60ae29116b62c9c87d9`; GitHub currently reports `mergeable=false`.
- PR #3: open, non-Draft, unmerged; head `c7a1f0086a154ded8c18c72859edec5c3c4482a6`; GitHub currently reports `mergeable=false`.
- Branch comparisons against `main`:
  - `integration/dro-site-completion`: 784 commits ahead, 19 behind; 195 changed files in the comparison.
  - `fix/phone-control-webrtc-v2` (PR #2): 20 ahead, 42 behind; 8 changed files.
  - `feature/dro-digital-lab-v1` (PR #3): 86 ahead, 35 behind; 20 changed files.
  - `feature/dro-phone-control`: 50 ahead, 57 behind; 22 changed files.
- The unusually high integration commit count is a history divergence signal, not evidence that 784 independent product features were added. Review the actual tree diff and merge-base; do not use commit count as a feature count.

### Exact file overlap

- PR #2 and PR #5 overlap in 6 files:
  - `android/app/build.gradle.kts`
  - `android/app/src/main/java/com/xxx/superapp/DROAccessibilityService.kt`
  - `android/app/src/main/java/com/xxx/superapp/DroWebRtc.kt`
  - `app/api/phone-control/webrtc/route.ts`
  - `app/phone-control/page.tsx`
  - `lib/dro-phone-control.ts`
- PR #3 and PR #5 overlap in 12 files:
  - `android/app/build.gradle.kts`
  - `android/app/src/main/java/com/xxx/superapp/DROAccessibilityService.kt`
  - `app/api/trading/close/route.ts`
  - `app/api/trading/order/route.ts`
  - `app/api/watchlist/route.ts`
  - `app/globals.css`
  - `app/page.tsx`
  - `lib/exchange/binance.ts`
  - `lib/market.ts`
  - `lib/shared-watchlist.ts`
  - `lib/trade-command-engine.ts`
  - `lib/trade-lifecycle.ts`
- PR #2 and PR #3 overlap in 2 files: Android Gradle and DROAccessibilityService.
- PR #2 has two files unique to its own diff: Android release workflow and ScreenCaptureService.
- PR #3 has eight files unique to its own diff: Android build workflow, AndroidManifest, Chat/Settings/Website activities, DigitalLabActivity, backup rules and data-extraction rules.
- PR #5 contains the broader current integration implementation, but overlap means it must not be assumed to contain every newer fix from PR #2 or every Android UI feature from PR #3. The exact patches must be reviewed and selectively reconciled.

### Reconciliation decision

1. Do not merge PR #2 or PR #3 directly into PR #5 or `main`; both are currently reported non-mergeable and significantly diverged.
2. Keep PR #5 as the integration candidate while preserving the original PR branches unchanged as source references.
3. For each overlapping path, compare the actual base, PR #2/#3 patch, and PR #5 file. Port only verified missing behavior into a dedicated reconciliation branch; do not replace whole files blindly.
4. Prioritize Android build configuration and accessibility service first; then WebRTC/session lifecycle and phone-control API; then trading lifecycle/order safety, exchange adapter, market provider behavior, and shared watchlist persistence.
5. Preserve PR #3's standalone Android activities and manifest/resources unless a code-level audit proves they are obsolete. Do not silently drop Digital Lab, Chat, Settings or Website screens.
6. Before creating a reconciliation branch or changing PR targets, verify the current merge base and exact file contents. This audit has not merged, rebased, cherry-picked, retargeted or deployed any branch.

### Remaining Stage 1 actions

- [ ] Fetch and review full base/head versions for each of the 16 overlapping paths; inspect imports, signatures, schema changes and call sites, not just patch text.
- [ ] Resolve the 6 PR #2/#5 overlaps with explicit behavior-level decisions and tests.
- [ ] Resolve the 12 PR #3/#5 overlaps; add Android UI-only files to the candidate without dropping existing web/trading behavior.
- [ ] Build Android debug and release variants after the final merged source is assembled; confirm signing and install on a real device.
- [ ] Run full web CI and targeted phone-control, trading lifecycle, exchange adapter and shared-watchlist tests on the exact reconciliation head.
- [ ] Only after a reviewed candidate exists, refresh PR mergeability and request explicit approval before merge/deploy.

No branch was merged, rebased, cherry-picked or deployed as part of this audit. No Testnet or LIVE order was sent.


### First overlap code review — 2026-12-15 19:28 UTC+03:30

The following paths were compared at source level, not just by filename.

- `lib/exchange/binance.ts`: PR #3 is older than integration. It does not contain the dedicated Futures position-mode query or bounded paginated fill retrieval now present in integration. Do not copy PR #3's whole adapter over integration.
- `app/api/trading/close/route.ts`: integration has stronger safeguards than PR #3, including explicit preview-only CONFIRM semantics, caller idempotency reservation before exchange submission, and ambiguous-outcome recovery/reconciliation. Preserve integration as the base; port no older route wholesale.
- `app/api/trading/order/route.ts`: integration adds a valid market-reference-price requirement for base-quantity MARKET orders before notional/risk validation. PR #3 does not have this guard. Preserve integration behavior.
- `lib/trade-lifecycle.ts`: both branches include parent-position partial-close reconciliation and protective-order handling. Integration additionally accounts for cumulative quote deltas, incremental exit prices, allocated entry fees and close fees. Preserve the integration accounting implementation; regression-test the parent/child close lifecycle against PR #3's intended behavior.
- `android/app/build.gradle.kts`: integration already has Java/Kotlin 17 and the WebRTC dependencies from PR #3, but its version is still 2 / 1.0.1 while PR #3 specifies 4 / 1.2.0. Version bump must be deliberate and only after APK build/release verification.
- `android/app/src/main/AndroidManifest.xml`: integration currently launches `MainActivity` and does not register PR #3's `DigitalLabActivity`, `DROChatActivity`, `DROSettingsActivity` or `DROWebsiteActivity`. PR #3's launcher/activities and backup-exclusion XML are distinct Android UI functionality and must be preserved/ported after validating their runtime/API assumptions. Keep the existing overlay, accessibility and ScreenCapture services.
- `android/app/src/main/java/com/xxx/superapp/DroWebRtc.kt`: PR #2 adds session restart detection, signal de-duplication, portrait/landscape capture sizing and cleanup. Integration has a separate pending-remote-ICE-candidate queue/flush implementation. These are complementary behaviors; the correct reconciliation is a tested combined implementation, not a file replacement.
- `app/api/phone-control/webrtc/route.ts`: integration rejects array payloads and accepts the current nested signal payload while retaining compatibility with the legacy body shape. PR #2 requires the nested `payload` shape and rejects the legacy form. Preserve integration's compatibility behavior and add tests for both supported client payload forms.

This review identifies two concrete Android preservation tasks (Digital Lab activities/resources and combined WebRTC lifecycle behavior) and confirms that the older PR #3 trading/exchange files should not overwrite the hardened integration versions. No application source files have been overwritten as part of this review.

### WebRTC reconciliation and CI retry — 2026-12-15 19:45 UTC+03:30

#### PR #2 vs integration WebRTC source review

Compared `android/app/src/main/java/com/xxx/superapp/DroWebRtc.kt` in PR #2 (`fix/phone-control-webrtc-v2`) with the reconciliation branch.

- Integration already contains PR #2's session restart detection, peer recreation, ICE restart attempts, adaptive portrait/landscape capture sizing, quality-control data channel handling and cleanup.
- Integration additionally contains a pending remote ICE candidate queue and flush after remote SDP installation, plus signal-ID de-duplication.
- PR #2's current file does not contain the pending candidate queue. Replacing integration's file with PR #2 would regress ICE ordering behavior.
- Therefore no wholesale PR #2 WebRTC file was copied. The current integration implementation is retained as the stronger combined baseline.

#### New bounded signal de-duplication behavior

- Replaced the unordered mutable set with an insertion-ordered `LinkedHashSet`.
- Added `markSignalSeen`: repeated nonblank signal IDs are ignored; blank IDs remain processable for backward compatibility.
- The seen-ID cache is bounded to 500 entries by evicting only the oldest ID rather than clearing the entire set. This reduces unnecessary replay of previously seen signals after cache rollover.
- This is a memory/behavior hardening change; Android CI is still required to validate compilation and runtime behavior.

#### Android CI result and mitigation

- The earlier PR validation build failed while downloading `com.google.code.findbugs:jsr305:3.0.2` from Maven Central with HTTP 429 Too Many Requests. This is a dependency-repository rate-limit failure, not a Kotlin/compiler diagnostic.
- The exact earlier commit's push-triggered Android build completed successfully, producing Debug and Release build outputs in CI.
- The workflow now retries up to three times only when Gradle output contains a Maven HTTP 429 / Too Many Requests response, uses at most two Gradle workers, and fails immediately for unrelated compilation/build errors.
- Latest commit at time of this note: `93263acaea91cadfd64daa13a90501825a76429e`.
- CI for that latest commit has been queued/in progress; no success claim is made until the run completes.

No PR was merged, no production deployment occurred, no Testnet or LIVE order was sent, and no APK was published as a release.


### PR #2 overlap final behavior review — 2026-12-15 19:55 UTC+03:30

Reviewed the remaining PR #2 / integration overlaps:

- `DROAccessibilityService.kt`: integration is stronger than PR #2. It polls on a dedicated scheduled executor independent of accessibility UI events, prevents overlapping polls with an atomic guard, checks global-action return values, supports distinct SWIPE and SCROLL handling, and reports gesture success/failure from the asynchronous gesture callback. PR #2 reports gesture success immediately and only polls when an accessibility event arrives. Do not copy PR #2's older service.
- `app/phone-control/page.tsx`: integration adds persisted session-mode display/change, OBSERVE mode handling, command idempotency keys, explicit error handling, and disables the not-yet-implemented screenshot action rather than advertising a nonfunctional control. PR #2 lacks these safeguards. Preserve integration.
- `app/api/phone-control/webrtc/route.ts`: integration rejects array payloads and keeps compatibility with the nested payload contract; PR #2's validation is weaker. Preserve integration.
- `lib/dro-phone-control.ts`: integration adds phone action schema validation, explicit mode allow-list, OBSERVE read-only enforcement, and cancellation of queued actions when switching to OBSERVE. PR #2 lacks these protections. Preserve integration.

All six PR #2 / PR #5 overlap files have now been reviewed at behavior level. No PR #2 file replacement is required; the integration branch already contains the desired behavior or a safer implementation.

### PR #6 branch ancestry reconciliation

- The PR branch was one commit behind the integration base because the base contained the first code-level audit in `docs/DRO_PRE_MAJOR_UPDATE_BACKLOG.md`.
- Reconciled the document content and created a two-parent merge commit `49c1d95d0df48aab6cf98274eac8e4ecab6986b6` with the integration base as the second parent. The tree retained all reviewed Android changes.
- GitHub compare now reports PR #6 branch as 18 commits ahead and 0 behind integration; GitHub reports the PR mergeable=true.
- Latest PR head at this review: `49c1d95d0df48aab6cf98274eac8e4ecab6986b6`.
- Latest Android PR validation for that exact head: queued/in progress at the time of this note. Earlier Android PR validation for `93263aca` succeeded for both Debug and Release APK builds and artifact upload.
- Web CI for `dbac301c` succeeded, including tests, typecheck, strategy benchmark, build and route smoke tests.

No production deploy, PR #5 merge, Testnet order or LIVE order occurred.


### PR #3 remaining web/trading overlap review — 2026-12-15 20:05 UTC+03:30

Reviewed the remaining PR #3 / integration shared files:

- `app/page.tsx`: integration is the stronger version. It retains custom watchlist add/remove, PWA install flow, and live market updates, while adding Futures WebSocket as the primary feed and a Spot fallback. PR #3 only uses the Spot WebSocket endpoint. Do not copy PR #3's homepage over integration.
- `app/globals.css`: both versions define the same relevant CSS class set, including Phone Control, settings, watchlist, image scan, Deep Scan, analyst and DRO chat styles. No missing PR #3-only class was identified.
- `app/api/watchlist/route.ts`: both versions enforce same-origin mutations, JSON content type, request-size limits, authenticated changes, rate limiting, symbol validation and no-store responses. Integration uses the shared request/rate-limit helpers; no PR #3-only behavior needs porting.
- `lib/shared-watchlist.ts`: both versions implement the same shared-database symbol list and 20-symbol limit; integration is the current canonical implementation. No wholesale replacement needed.
- `lib/market.ts`: provider validation, freshness/quality metadata, and multi-provider market snapshot logic are equivalent; the files are functionally aligned. No port needed.
- `lib/trade-command-engine.ts`: PR #3 contains older direct Futures close/protection execution paths. Integration intentionally blocks autonomous Futures close/protection in this natural-language executor and directs Futures closes to the dedicated reduceOnly endpoint. Integration also blocks Spot bracket protection until atomic OCO/equivalent behavior is verified and uses command idempotency before close submission. These are deliberate safety constraints; do not copy PR #3's broader execution paths.

Together with the earlier overlap review, all 12 PR #3 / PR #5 shared paths have now received a behavior-level review. The only PR #3-only Android activities/resources were preserved in PR #6; no older trading/exchange code was copied.

### Current Stage 1 state

- PR #2 overlap review: complete; integration has equal or stronger behavior across all 6 shared files.
- PR #3 overlap review: complete; integration's current web, market, watchlist, exchange and trading safety behavior is retained; unique Android UI files are preserved by PR #6.
- PR #6 branch comparison: 19 commits ahead, 0 behind integration after the explicit two-parent ancestry reconciliation.
- PR #6 is still Draft and not merged. GitHub last reported it mergeable, with checks pending/unstable.
- Android PR validation on commit `93263aca` succeeded for Debug and Release APKs. A newer PR validation run for the ancestry-reconciled head is still in progress.
- Web CI on the ancestry-reconciled head `49c1d95d` succeeded; the documentation-only follow-up is running its own CI.
- Remaining Stage 1 work: final latest-head Android CI, review PR #3's Android-only build workflow/manifest assumptions, run real-device install and screen-capture/Phone Control acceptance checks, then complete the PR #5/PR #6 integration plan.

No production deployment, PR #5 merge, PR #6 merge, Testnet order or LIVE order occurred.


### Android Settings connectivity audit — 2026-12-15 20:12 UTC+03:30

Reviewed the preserved native Settings and Website screens.

- Found a real Settings test-connection bug: the button used the previously saved `server_url` preference rather than the URL currently entered in the form. This could test the wrong server before/after editing the field.
- Fixed the action to validate HTTPS and test the current field value directly; it no longer depends on saving the setting first.
- The Website screen already rejects non-HTTPS base URLs, disables file/content access in WebView, and destroys the WebView on exit.
- The Settings screen documents that local chat/journal history remains on-device and does not store exchange API keys.

Latest Android Settings commits: `7964a1c` and `2982439`. Fresh CI is required for these latest edits; no build-success claim is made for them yet.


### Full-branch audit continuation — 2026-12-15 20:54 UTC+03:30

Audited the recursive tree at branch head during this review: 322 tracked files, including 80 API route files, 100 library files, 22 Android files, 53 test files and 4 GitHub Actions workflows. This is a staged risk-based audit; it is not a claim that every line in all 322 files has been manually verified.

#### Concrete issues found and fixed on the PR #6 branch

1. **WebRTC schema DDL ran on every poll.** `lib/phone-webrtc.ts` previously executed `CREATE TABLE/INDEX IF NOT EXISTS` on each signal GET/POST. It now memoizes a single in-flight schema initialization promise and retries initialization only after a failure.
2. **WebRTC signals could be lost before the peer processed them.** The server previously deleted signals immediately after reading them. Signaling now retains messages until the receiving web or Android peer acknowledges the signal IDs. Both clients acknowledge processed/previously seen messages and leave unprocessed messages available for retry. Old unacknowledged rows are bounded by a 10-minute cleanup window.
3. **Re-pairing did not revoke previous Android device tokens.** `pairDevice` now revokes prior device sessions for that device inside the pairing transaction before issuing the replacement token.
4. **Android WebRTC leaked SurfaceTextureHelper resources on reconnect/restart.** `DroWebRtc.kt` now retains the helper and disposes it together with the capturer/video source during session restart, peer reconnect and service shutdown.
5. **Accessibility actions ignored the configured DRO server.** `DROAccessibilityService.kt` had a hard-coded production URL for action polling and result reporting, while Settings/Pairing/Chat/WebRTC used the configured server. It now reads the same `dro_control.server_url` preference and rejects non-HTTPS URLs. This closes a real custom-server mismatch.
6. **Verification endpoints lacked route-level rate limits.** Email/SMS verification send and verification-check endpoints now apply per-process request limits and return HTTP 429 with Retry-After. The helper is process-local, so a shared/distributed limiter remains a production-hardening item for multi-instance deployments.

#### High-risk areas reviewed in this continuation

- Phone-control pair/session/WebRTC/action/heartbeat/config API routes and the Android WebRTC/accessibility clients.
- Trading order, close, protection, emergency-stop and Testnet certification paths; Binance adapter, Testnet preflight and reconciliation helpers.
- Auth registration/login and email/SMS verification routes.
- Android manifest and primary app screens/settings/site/chat.
- CI and Android validation workflow triggers.

#### Known limitations / findings not yet closed

- WebRTC TURN configuration is optional. Without a configured TURN relay, some carrier/NAT networks may fail to establish a peer connection even when STUN works. Real-network/device acceptance remains required.
- The Android signing public key is provisioned and sent during pairing but is not yet used for request signatures/challenge-response. Device authorization currently relies on the random bearer token stored encrypted with Android Keystore.
- Request rate limiting currently uses process memory; it is not globally consistent across multiple Render instances and depends on trustworthy proxy IP headers. Replace with shared storage and verify proxy header behavior before scaling.
- Real Android hardware testing remains outstanding: permission flow, custom server, pairing/token rotation, TURN, live stream, reconnect, accessibility gestures, text entry, OBSERVE mode and emergency stop.
- Trading live entry remains deliberately blocked pending exchange-side SL/TP protection verification. CONFIRM remains preview-only. No Testnet or LIVE order was sent in this audit.
- Full branch review continues; areas still requiring focused review include the complete market-provider/freshness pipeline, analyst/evidence contracts, learning scheduler persistence, all remaining API routes, and UI controls/call-site wiring.

#### Latest branch and CI snapshot at time of note

- Branch: `reconciliation/stage-1-pr-overlap`
- Latest commit: `b9ba97e145da8fb235da52a011da8d481a71dc5b`
- PR #6 remains Draft, open and unmerged; branch is 34 commits ahead / 0 behind integration at the last compare before this addendum.
- Android build validation run [49595230011](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49595230011) is in progress.
- Web CI run [49595214213](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49595214213) is in progress.
- Previous exact-head Android run [49592531834](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49592531834) passed before the WebRTC acknowledgement, token-rotation, helper-lifecycle, accessibility-server and verification-rate-limit changes.

No merge, production deployment, Testnet order, LIVE order or release publication was performed.


### Futures-primary market integrity audit — 2026-12-15 21:05 UTC+03:30

A further cross-layer review found that the analysis engine was Futures-first, but the visible chart/API path was not consistently Futures-first. This could display a Spot candle/book beside Futures trade-flow and mislead the user about the execution venue.

#### Concrete issues fixed

1. **Chart candles were Spot while DRO execution analysis was Futures.** `/api/klines` and the MarketChart REST fallback used Binance Spot kline endpoints; the chart WebSocket used the Spot stream. Both now use Binance USD-M Futures REST and `wss://fstream.binance.com`.
2. **Chart order book was Spot while trade tape preferred Futures.** `/api/orderbook` now reads USD-M Futures depth; `/api/trades` no longer silently falls back to Spot aggTrades. If Futures trades are unavailable, the endpoint returns an unavailable response instead of mixing venues.
3. **Live candle volume units differed from REST.** MarketChart's WebSocket update used quote volume (`k.q`) while REST returned base volume (`x[5]`). It now uses Futures base volume (`k.v`) consistently.
4. **REST order-book imbalance used incompatible units.** The endpoint returned absolute notional difference while the UI rendered it as a percentage. It now returns normalized percentage imbalance and separately exposes `imbalanceNotional`.
5. **Generic market snapshot freshness was based on local receipt time.** This could label cached/old provider data as live. CoinGecko now requests `last_updated_at`, Binance uses `closeTime`, and CryptoCompare uses `LASTUPDATE`. Missing/invalid or implausibly future timestamps are stale; small provider clock skew (up to 30 seconds) is tolerated. Added deterministic freshness boundary tests.
6. **Stale generic market snapshots still counted as valid in the intelligence loop.** The market quality factor and top-level `dataValid` now require all returned reference snapshots to be fresh.
7. **Signal/forecast/trade-plan helpers could substitute Spot price when Futures price was missing.** The signal and forecast engines now require Futures price and Futures candle history; intelligence memory, forecast snapshots and blocked-plan reference entries no longer substitute Spot price. Spot remains a separately labelled reference source.

#### Validation status

- Web CI run [49596657125](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49596657125) for source head `62753b3510dfc8168b207cacec02dfde02bc84ef`: npm install and test suite passed; typecheck was running at the time of this note.
- Android validation run [49596681672](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49596681672) for the same source head: source/resource verification and Gradle setup passed; Debug/Release APK build was running.
- Previous web CI run [49596373941](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49596373941) passed for earlier head `dc9f33a`, before the chart and Futures-only signal changes.
- These changes are code-reviewed and CI-pending; do not treat them as production-verified or real-exchange-tested.

No merge, production deployment, Testnet order, LIVE order or release publication was performed.


### Auth, API abuse and safety-UI audit — 2026-12-15 21:18 UTC+03:30

#### Additional concrete findings fixed

1. **Concurrent verification sends could bypass the 60-second cooldown.** Email verification used a check-then-insert flow without a lock, while Twilio SMS did not use the per-account cooldown at all. Added an `auth_verification_sends` table and transaction-scoped advisory locks per user/channel. Both email and SMS now reserve a cooldown atomically before delivery.
2. **Concurrent OTP checks could exceed the five-attempt limit.** Verification now locks the active code row with `FOR UPDATE`, commits failed-attempt increments before returning the error, and consumes the code atomically on success. Hash comparison uses `timingSafeEqual`.
3. **Auth and phone-control request bodies were not consistently bounded.** Login, registration, verification, pairing, session management, device heartbeats/actions and WebRTC signaling now use bounded JSON parsing. WebRTC and device polling/result endpoints also have route-level rate limits.
4. **Trading endpoints lacked consistent abuse/body controls.** Order, close, protection and reconciliation requests now have rate limits and bounded bodies. The trading emergency-stop endpoint now requires same-origin JSON, a strict boolean `enabled`, a small body cap and a rate limit.
5. **Emergency-stop UI could remain optimistically toggled after an API failure.** The Settings UI now rolls back the displayed state on HTTP/API failure and reflects the server-confirmed value on success.
6. **Market data endpoints could be polled without route-level limits.** Added limits to market snapshot, price, klines, orderbook, trades, global metrics and intelligence endpoints. Symbol/interval/limit query validation was tightened on the Futures chart routes.
7. **Advanced market status could report LIVE when only Spot data was available.** The advanced endpoint now requires a healthy Futures price and at least 20 Futures candles; the UI only labels the feed LIVE when those Futures health checks pass.
8. **Auth health-check pools could remain open on query failure.** The endpoint now closes the temporary pool in a `finally` block, has a request limit and no longer returns raw database error codes.
9. **Encrypted device-token preferences were not excluded from Android backup.** Added `dro_secure.xml` to cloud backup and device-transfer exclusions because the Android Keystore encryption key is not restored with backed-up ciphertext.
10. **Authenticated user response caching was not explicitly disabled.** `/api/auth/me` now sends `Cache-Control: no-store`.

#### Latest validation

- Current source head at time of note: `58b98eeb2664c01ae37e40264414ce7b99144a86`.
- Web CI [49599206899](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49599206899) is in progress (dependency installation stage).
- Android validation [49599222744](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49599222744) is in progress (Android SDK setup stage).
- Earlier web CI [49596657125](https://github.com/fazl09927194048-art/market-intelligence/actions/runs/49596657125) passed before the later API/auth/Phone Control hardening changes; do not treat it as validation of this latest head.

No production deployment, merge, Testnet order, LIVE order or release publication was performed.


### Final audit pass — auth concurrency, API guards and UI safety — 2026-12-15 21:28 UTC+03:30

Additional corrections after the prior audit note:

- Added dedicated `auth_verification_sends` cooldown storage and transaction-scoped advisory locks. Email and SMS send reservations now serialize per account/channel; SMS no longer relies only on per-IP limits.
- OTP verification now uses row locking and commits failed-attempt increments before returning, preventing concurrent requests from bypassing the five-attempt ceiling. OTP hash comparisons are constant-time.
- Added bounded JSON parsing to login, registration and verification endpoints; login now rejects passwords outside the supported 1–128 character range.
- The auth health route now closes its short-lived PostgreSQL pool on both success and failure and rate-limits probes. Authenticated `/api/auth/me` responses are explicitly no-store.
- Added request rate limits and body caps to trading order, close, protection and reconciliation routes; the trading emergency-stop endpoint additionally requires a same-origin JSON request and a strict boolean.
- Phone session management, pairing, heartbeat, action polling/results and WebRTC signaling now have body caps and route limits. Market/chart/global/intelligence routes have per-route limits and stronger query validation.
- Advanced market endpoint and DRO panel now require healthy Futures price + OHLCV before showing LIVE; Spot-only data is not accepted as a healthy Futures snapshot.
- Settings now rolls back the emergency-stop toggle when the API fails and displays the limitation explicitly: emergency stop blocks new entries, but does not cancel already-open exchange orders or close existing positions.
- Android cloud backup/device transfer excludes both `dro_control.xml` and `dro_secure.xml`; the latter contains encrypted device-token material whose Android Keystore key is not restored with backup.

#### CI note

The validation concurrency groups intentionally cancel superseded runs when new commits arrive. On source head `58b98eeb`, web tests, typecheck and strategy benchmark all passed before the run was superseded during production build; Android SDK/resource verification passed before its APK build was superseded. These are partial checks, not a successful final CI result. A new run for the latest source head is required before calling the branch green.

No production deployment, merge, Testnet order, LIVE order or release publication was performed.


### Prediction learning correctness audit — 2026-12-15 21:42 UTC+03:30

A further audit of persistent learning found a high-impact label-timing and venue-integrity defect:

1. **Predictions were evaluated after a fixed 15 minutes regardless of their declared horizon.** The due query now waits until `created_at + horizon_minutes` (legacy rows without a horizon use a documented 15-minute default).
2. **Learning labels used only the current price, not the price path during the forecast horizon.** The evaluator now fetches historical, closed Binance USD-M Futures candles from the prediction start through the completed horizon. Spot fallback has been removed.
3. **Target/stop ordering is unknown when both levels fall within the same OHLC candle.** Added a pure outcome evaluator that returns NEUTRAL/AMBIGUOUS in this case rather than guessing which level was hit first.
4. **Incomplete or gapped history is not used to label a prediction.** The evaluator requires a complete contiguous closed-candle path through the horizon; unavailable history is skipped rather than treated as a loss/win.
5. Added unit tests for first target touch, first stop touch, same-candle ambiguity, horizon-close direction, flat movement and candle gaps.

Also added rate limiting to the DRO evaluation/evolution/learning/status routes, bounded evolution/learning payloads, and changed prediction evaluation to a small batch to limit exchange/API load.

This materially improves learning-label integrity but still needs CI validation and a controlled historical-data test before production use.
