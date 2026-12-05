# `core/dashboard` — owner-only access

Single responsibility: decide whether a request may see or change the owner's settings.

- `verifyPassword(submitted, expected)` — constant-time comparison over SHA-256 digests. An unset
  password never matches.
- `createSession` / `verifySessionToken` — `oc_session = <expiryMs>.<hmacSHA256(expiryMs)>`, 7 days.
  Signature first, then expiry; a tampered cookie fails before the clock is read.
- `sessionCookie` / `readSessionCookie` / `clientLockKey` — `HttpOnly`, `Secure` in production,
  `SameSite=Lax`, `Path=/`; the throttle key is a salted hash, never the raw address.
- `guardDashboardRequest(request)` and `guardDashboardToken(token)` — the two entry points used by the
  API routes and the server components respectively. Missing configuration is `503`
  (`dashboard_not_configured`); a missing, expired or forged cookie is `401`.

Must **not**: contain page markup, touch the database, or decide *what* a setting means (that is
`core/settings`). There is no edge middleware on purpose: one HMAC implementation in one runtime is
easier to keep correct than two.

`dashboard_login_attempts` (repo: `core/db/repositories/dashboard-login-attempts.ts`) persists the
5-failures-per-15-minutes throttle, because serverless instances share no memory.
