# TransitPulse — Security Audit Report

**Scope:** Authentication, JWT & WebSocket Session Security, XSS Mitigation, Input Validation, Rate Limiting, Secrets & Audit Redaction, Database Safety, and Container Hardening.

---

## 1. Confirmed Controls & Fixes

### 1.1 Stored XSS Elimination (`safeDom.ts` & `safePlainText`)
- **Risk Before Fix:** Map rendering in `LiveMapCanvas.tsx` constructed raw HTML template strings for Leaflet `divIcon` badges, hex tooltips, and click popups containing database fields (`fleetNumber`, `badge`, `routeCode`, `routeName`). Any `<img onerror=...>` or `<script>` stored via Fleet/Route/Device mutations could execute in an operator's browser.
- **Implemented Defense-in-Depth:**
  1. **Output Encoding (DOM APIs):** `apps/web/src/utils/safeDom.ts` constructs every marker, SVG arrow, terminal badge, stop index badge, H3 cell count badge, tooltip, and popup via `document.createElement()`, `document.createElementNS()`, and `.textContent = ...` with strict `sanitizeHexColor()` (`^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$`) and `safeHeading()` normalization. Zero `innerHTML` or `dangerouslySetInnerHTML` usages exist across `apps/web/src`.
  2. **Input Rejections:** `@transitpulse/shared` exports `safePlainText(min, max)` rejecting `<`, `>`, and ASCII control bytes (`charCode < 0x20`). Applied to mutable string inputs across `fleet.router.ts`, `devices.router.ts`, `routes.router.ts`, `users.router.ts`, and `alerts.router.ts`.
- **Verification:** `apps/api/tests/xss.safety.test.ts` (API rejects `<script>` / `<img onerror>` payloads with 400) + `tests/e2e/security-hardening.spec.ts` (asserts 0 `<script>`, `[onerror]`, `[onload]`, `[onclick]` nodes inside `.leaflet-pane`).

### 1.2 WebSocket Authentication, Expiry & Room RBAC (`realtime.ts`)
- **Handshake:** Rejects missing, malformed, non-`HS256`, expired, `revokedJti`, or inactive-user JWTs before upgrading connections.
- **Session Lifetime Enforcement:** Schedules per-socket `exp` timeout timers alongside periodic sweep checks (`sweepIntervalMs`); emits `auth:expired` and closes expired or revoked sockets.
- **Logout & Account Deactivation Propagation:** Calling `POST /auth/logout` adds the access token `jti` to Redis `tp:auth:revoked_jti:{jti}` and disconnects live sockets via `realtime.disconnectJti(jti)`. User deactivation via `/users/:id` invokes `realtime.disconnectUser(userId)`.
- **Silent Client Reauthentication:** `TransitContext.tsx` schedules proactive `/auth/refresh` 45s before JWT `exp` and pushes `auth:refresh` over the existing socket.
- **Room Authorization:** `subscribe:route` and `subscribe:bus` validate strict UUID format (`UUID_REGEX`) and verify entity existence in PostgreSQL before `socket.join(...)`. `subscribe:admin` enforces `socket.data.user.role === 'ADMIN'`.

### 1.3 Authentication, Token Rotation & Secret Hygiene
- **Algorithm Pinning:** All `jwt.sign()` and `jwt.verify()` calls pin `HS256`.
- **Timing-Safe Login Verification:** Unknown/inactive user lookups still run `scrypt` verification against a constant pre-computed dummy hash to equalize response latency.
- **Atomic Refresh Token Rotation:** `auth.service.ts` performs `prisma.refreshToken.updateMany({ where: { id: existing.id, revokedAt: null }, data: { revokedAt: new Date(), replacedByTokenHash: nextHash } })` inside a database transaction. Concurrent replay triggers `count !== 1`, immediately revoking the token family and logging `TOKEN_REUSE_DETECTED`.
- **Cookie-Only Refresh Tokens:** `/auth/login` and `/auth/refresh` transmit refresh tokens strictly via `httpOnly`, `sameSite: 'lax'` (`secure` in prod) cookies (`tp_refresh_token`), omitting `refreshToken` from JSON responses.

### 1.4 Rate Limiting & Device Key Isolation
- **Proxy Awareness:** `TRUST_PROXY` env flag configures Express `trust proxy` cleanly without trusting spoofable `X-Forwarded-For` headers when unset (`false` default).
- **Split Ingestion Quota:** `ingestLimiter` (IP-based, 600/min) runs prior to `deviceAuth`, while `ingestDeviceLimiter` (120/min keyed strictly by verified `req.device.deviceId`) runs *after* scrypt credential verification, preventing spoofed `X-Device-Id` headers from starving legitimate GPS units.
- **Login Protections:** Both IP+email (`authLoginLimiter`, 20/15m) and IP-only (`authLoginIpLimiter`, 100/15m) protect `/auth/login`; failed logins record redacted audit trails (`password` / `apiKey` stripped) attributed to caller IP (`actorUserId: null`), never misattributed to administrators.

### 1.5 Test DB Guard & Fixture Isolation
- `apps/api/tests/helpers/test-db-guard.ts` forbids implicit fallback to dev `DATABASE_URL` or `REDIS_URL`, requires `*_test` database names (`SELECT current_database()`), requires Redis DB `>= 1`, and `seed()` takes `{ writeSimulatorKeysFile: false }` so test runs never overwrite `.simulator-keys.json`.

---

## 2. Security Verification Summary

| Suite | Result |
|---|---|
| `tests/security.rbac.test.ts` (Vitest) | Passed (5/5): RBAC matrix, atomic parallel refresh race, key rotation, HS256 & IP limiter |
| `tests/realtime.ws.test.ts` (Vitest) | Passed (4/4): Expired/invalid tokens, room RBAC, live `exp` disconnect + `auth:refresh`, `jti` + user deactivation disconnect |
| `tests/xss.safety.test.ts` (Vitest) | Passed (1/1): `<script>` & `<img onerror>` rejected |
| `tests/test-db-safety.unit.test.ts` (Vitest) | Passed (4/4): Production/dev DB & Redis DB 0 guards |
| `tests/e2e/api/*.api.spec.ts` + `security-hardening.spec.ts` (Playwright) | Passed across cross-browser run |
