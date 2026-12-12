# DRO Advanced Market Intelligence

A Next.js market-intelligence platform for cryptocurrency markets. The primary analysis path is Binance USD-M Futures, with Spot used as a clearly disclosed fallback. The application includes market data, news context, 33 rule-based analyst roles, risk controls, exchange connectivity, a watchlist, chart-image analysis integration, and Android phone-control tooling.

## Core capabilities

- Futures-first live market prices, OHLCV, order book and aggregate trade flow.
- Spot fallback when Futures data is unavailable, with source warnings rather than silently mixing data.
- Funding rate, open interest, basis and market-regime context.
- Multi-factor analysis with 33 specialist rule-based analysts and an auditable consensus.
- Analyst forecast memory and outcome evaluation when a valid reference price is available.
- Database-backed watchlist and trade/order lifecycle records.
- Exchange Manager for Binance Spot and USD-M Futures.
- Paper trading, risk policy, emergency stop, trade reconciliation and protection-order tracking.
- Chart-image evidence extraction through an optional server-side vision provider.
- Android companion pairing, remote screen signaling and guarded accessibility actions.

## Local development

Requirements: Node.js 20 or newer and a PostgreSQL database.

```bash
npm install
npm run dev
```

Validation commands:

```bash
npm test
npm run typecheck
npm run build
```

## Deployment on Render

The production web service is hosted on Render. The repository's `render.yaml` describes the web service and expects the database URL to be supplied externally; it does not create or migrate a database automatically.

Configure the following environment variables in Render:

| Variable | Required | Purpose |
|---|---:|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string for users, exchanges, trades, watchlist and phone-control state. |
| `AUTH_SECRET` | Yes | Signing secret for authentication sessions. |
| `EXCHANGE_CREDENTIALS_KEY` | For exchange storage | Stable encryption key for stored API credentials. Keep it unchanged after credentials are saved; rotating it makes existing encrypted credentials unreadable. |
| `DRO_TURN_URLS` | Optional | Comma-separated TURN server URLs for reliable WebRTC across restrictive networks. |
| `DRO_TURN_USERNAME` | Optional | TURN username. |
| `DRO_TURN_CREDENTIAL` | Optional | TURN credential. |
| `RESEND_API_KEY` | Optional | Email delivery provider. |
| `AUTH_EMAIL_FROM` | Optional | Verified sender identity for email delivery. |
| `DRO_VISION_API_KEY` | Optional | Server-side chart-image vision provider key. Core market analysis does not require this key. |
| `DRO_VISION_ENDPOINT` | Optional | Compatible vision endpoint; defaults to the OpenAI Chat Completions endpoint. |
| `DRO_VISION_MODEL` | Optional | Vision model name; defaults to `gpt-4o-mini`. |
| `DRO_LEARNING_TOKEN` | Optional but required for production learning writes unless `CRON_SECRET` or `FORECAST_EVALUATION_TOKEN` is already configured | Protects analyst-memory writes, learning cycles, backtest submissions and strategy-candidate changes. Never expose it to browser code. |

Never commit credentials or paste them into source files. Set secrets in Render's environment settings. Verify existing values before syncing a Blueprint, especially `DATABASE_URL` and `EXCHANGE_CREDENTIALS_KEY`.

## Trading safety

- PAPER mode is available for simulated execution.
- CONFIRM mode currently provides a preview only; the confirmation-to-live-submission workflow is not implemented.
- Autonomous live entries are intentionally blocked until exchange-side stop-loss and take-profit placement can be submitted and verified as part of a safe entry workflow.
- Futures protection/stop adjustment and Binance Hedge Mode auto-close remain blocked until positionSide-aware, reduceOnly behavior is implemented and tested.
- Keep `FLI_LIVE_TRADING_ENABLED` disabled until Binance Testnet entry, partial fill, protection, close and reconciliation scenarios pass.
- A recommendation from the exit engine is advisory; it is not an exchange order.

## Data quality

Public market endpoints may be rate-limited or unavailable. The application records source health and warnings. Missing liquidation data is not represented as a confirmed zero-pressure signal. The 33 analyst roles are rule-based specialists, not 33 separate foundation models. Some evidence classes remain unavailable until their dedicated data source is connected.

## Architecture overview

- `app/page.tsx` — dashboard and live market stream.
- `app/api/analysis/route.ts` — Futures-first technical analysis endpoint.
- `app/api/trades/route.ts` — Futures aggregate trades with Spot fallback.
- `lib/market-advanced.ts` — market data collection and source-health tracking.
- `lib/analyst-brain.ts` — specialist analyst opinions and consensus inputs.
- `lib/analyst-memory.ts` — analyst forecast memory and outcome evaluation.
- `lib/exchange/` — exchange adapters, encrypted credentials and account access.
- `lib/trade-lifecycle.ts` — order/trade reconciliation and protection tracking.
- `lib/trade-command-engine.ts` — guarded trade commands and protection controls.
- `lib/dro-phone-control.ts` — Android pairing, sessions and action authorization.
- `app/api/phone-control/` — authenticated phone-control and WebRTC endpoints.
- `android/` — Android companion application.
- `.github/workflows/ci.yml` — unit tests, TypeScript validation and production build.
