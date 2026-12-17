# DRO two-factor authentication operations

DRO uses RFC 6238 TOTP (30-second period, six digits, SHA-1) and one-time recovery codes.

## Required server secrets

Set these as server-side environment variables in the hosting provider (for example, Render):

- `AUTH_SECRET`: existing high-entropy session-signing and recovery-code pepper. Keep it stable.
- `AUTH_ENCRYPTION_KEY`: a separate, base64-encoded 32-byte key used only for AES-256-GCM encryption of TOTP secrets.

Generate a key in a trusted terminal:

```sh
openssl rand -base64 32
```

Never commit either secret, put them in browser code, or expose them through a public API. The application intentionally refuses to start TOTP enrollment when `AUTH_ENCRYPTION_KEY` is absent or invalid. Existing password/token login remains available when 2FA is not enabled.

## User enrollment

1. An authenticated user starts setup in Settings → Security.
2. The server creates a random 160-bit Base32 secret, encrypts the pending value with AES-256-GCM, and expires enrollment after ten minutes.
3. The user adds the secret manually or opens the supplied `otpauth://` URI in an authenticator application.
4. Only after a valid TOTP is submitted does the server enable 2FA and issue ten recovery codes.
5. Recovery codes are displayed once. Only keyed hashes are stored. Each code can be consumed once.

## Login and recovery

When 2FA is enabled, token + password creates a five-minute, five-attempt challenge only; it does not create an authenticated session. A valid TOTP or unused recovery code completes the challenge and creates the session. Recovery codes are single-use.

Disabling 2FA requires the current account password and a valid authenticator code. It revokes all sessions and deletes outstanding recovery codes and pending challenges.

Users can rotate recovery codes from Settings → Security by confirming the current password and a fresh TOTP code. Rotation replaces the complete set atomically; all previous recovery codes become invalid immediately, and the ten new codes are shown only once. The TOTP time step is recorded to prevent reusing the same authenticator code for another sensitive action.

Login throttling always uses a keyed database bucket for the normalized account identifier (10 failures per 15-minute window). An additional source-IP bucket (30 failures per 15-minute window) is used only when `TRUST_PROXY_HEADERS=true`. Set that flag only if the hosting reverse proxy is configured to overwrite incoming `X-Real-IP` / `X-Forwarded-For` headers; otherwise leave it unset so attacker-controlled forwarding headers are ignored. A successful login clears the account bucket but deliberately retains the IP bucket so a successful login to one account cannot erase attack history against other accounts.

The account security page also records sign-ins whose browser User-Agent has not previously appeared in that account's session history. IP-only changes are not classified as new devices because mobile networks frequently rotate addresses. These events are displayed in the authenticated security page; this implementation records an in-app event and does not send email/SMS/push notifications. Browser User-Agent strings are client-provided metadata and are a heuristic, not cryptographic device identity.

## Key management and incident response

Back up `AUTH_ENCRYPTION_KEY` in the hosting provider's secret manager and a separate approved secrets vault. Losing or changing this key without re-encrypting stored TOTP secrets makes authenticator verification impossible for enrolled accounts. Key rotation must be a controlled migration: decrypt each secret with the old key, re-encrypt with the new key, verify the migration, then replace the environment variable. Do not rotate `AUTH_SECRET` casually; it also invalidates existing session signatures and recovery-code hashes.

Do not ask users to send TOTP secrets, recovery codes, account tokens, or passwords to support staff.
