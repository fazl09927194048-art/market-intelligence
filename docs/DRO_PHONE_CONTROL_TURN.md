# DRO Phone Control — TURN / ICE Recovery

The Phone Control WebRTC path supports STUN + TURN, browser/native ICE restart, and peer reconnect. TURN credentials are generated per authenticated user and expire automatically.

## Render environment variables

Set these on the FLI Render web service:

- `DRO_TURN_URLS` — comma-separated TURN URLs, for example `turn:turn.example.com:3478,turns:turn.example.com:5349`
- `DRO_TURN_SHARED_SECRET` — a strong Coturn REST API shared secret (at least 32 characters), configured identically as Coturn's `static-auth-secret`

Do not configure long-lived `DRO_TURN_USERNAME` or `DRO_TURN_CREDENTIAL` values in the application. The ICE config endpoint derives a short-lived username (`expiry:user-id`) and HMAC-SHA1 credential for each authenticated user/device. Credentials expire after one hour. If the shared secret is missing, DRO returns STUN-only configuration and reports TURN as unavailable rather than exposing a reusable static credential.

## TURN server

Use a real public TURN server with Coturn REST authentication enabled (`use-auth-secret` and `static-auth-secret`). Coturn supports UDP/TCP on 3478 and TLS/DTLS on 5349. Keep the relay UDP port range open on the TURN host.

Never put the shared secret in source control or send it to a browser/device. Only the derived, expiring credential is returned to authenticated clients.

## Recovery behavior

Browser:
1. Uses TURN + STUN from the authenticated ICE config endpoint.
2. Detects ICE `failed` / `disconnected`.
3. Calls `restartIce()` and sends a new SDP offer.
4. Retries peer creation after repeated failures.

Android:
1. Loads the same ICE server configuration with its device bearer token.
2. Detects native ICE failure/disconnect.
3. Calls native `restartIce()`, creates a new offer, and answers browser restart offers.
4. After repeated restart failures, tears down and recreates the peer/capture pipeline.

ICE restart is preferred over an immediate full reset because the WebRTC specification explicitly supports restarting ICE after a failed connection.
