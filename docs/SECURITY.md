# TransitPulse — Security Architecture & Threat Model

---

## 1. Security Principles

1. **Zero Trust at Boundaries:** Every human endpoint requires a valid JWT; every device ingestion endpoint requires a valid per-device API key; every Socket.IO handshake verifies JWT before joining rooms.
2. **Least Privilege & Default Deny:** Middleware enforces authentication globally unless explicitly allowlisted (`/health`, `/health/ready`, `/auth/login`, `/auth/refresh`, `/telemetry/ingest`, `/docs`).
3. **No Secret Exposure:** `.env` values are never logged, never returned in API responses, and never bundled into Vite (`VITE_*` variables contain public config only).
4. **Parameterized Queries Only:** All PostgreSQL/PostGIS queries use Prisma ORM or `Prisma.sql` parameterized tagged templates (`$1`, `$2`).
5. **Immutable Auditability:** Security events and state mutations are logged to `audit_logs` with correlation IDs and sanitized metadata.

---

## 2. Authentication & Refresh Token Rotation Workflow

```mermaid
sequenceDiagram
    autonumber
    participant C as React Client
    participant API as Auth Controller
    participant DB as PostgreSQL (users, refresh_tokens)
    participant RD as Redis (revoked_family)

    C->>API: POST /api/v1/auth/login { email, password }
    API->>DB: Lookup user by email
    API->>API: Verify scrypt password hash (or dummy scrypt on miss)
    alt Invalid Credentials or Inactive User
        API->>DB: INSERT audit_logs (AUTH_LOGIN_FAILED as ANONYMOUS)
        API-->>C: 401 Unauthorized (Generic error message)
    else Valid Credentials
        API->>API: Sign Access JWT (15m, HS256) + Generate opaque Refresh Token (7d)
        API->>DB: INSERT refresh_tokens (SHA-256 hash, family_id)
        API->>DB: INSERT audit_logs (AUTH_LOGIN_SUCCESS)
        API-->>C: 200 OK { accessToken, user } + Set-Cookie tp_refresh_token (HttpOnly)
    end

    Note over C,API: Access token expires after 15 minutes

    C->>API: POST /api/v1/auth/refresh (Cookie tp_refresh_token)
    API->>DB: Atomic UPDATE refresh_tokens SET revoked_at = NOW() WHERE id AND revoked_at IS NULL
    alt Count !== 1 or Unknown (Reuse Attack!)
        API->>DB: Revoke entire token family (UPDATE revoked_at = NOW())
        API->>RD: SET tp:auth:revoked_family:{familyId} = "1"
        API->>DB: INSERT audit_logs (AUTH_REFRESH_REUSE_DETECTED)
        API-->>C: 401 Unauthorized
    else Valid Active Token (Count === 1)
        API->>DB: Issue rotated token in same family_id
        API-->>C: 200 OK { accessToken, user } + Set-Cookie tp_refresh_token (HttpOnly)
    end
```

### Token Design Details
- **Access Token (JWT):** Short TTL (`15 minutes`), payload `{ sub: userId, role, email, jti }`, signed and verified with pinned `HS256` algorithm (`algorithm: 'HS256'` / `algorithms: ['HS256']`) across both Express REST middleware and Socket.IO `/realtime`.
- **Refresh Token:** Cryptographically random 48-byte opaque token (`crypto.randomBytes(48).toString('base64url')`), stored in PostgreSQL as `SHA-256(token)` with `family_id` and `expires_at` (`7 days`). Rotated atomically via conditional `UPDATE ... WHERE id = ? AND revoked_at IS NULL`.
- **Transport:** Issued strictly via `HttpOnly; SameSite=Lax; Path=/api/v1/auth` cookie (`tp_refresh_token`) and **omitted from JSON responses** of `/login` and `/refresh` so browser scripts cannot read it. Non-browser CLI/API clients may still supply `req.body.refreshToken` to `/refresh` or `/logout`.
- **Login Timing Equalization:** Missing or inactive users execute `verifyPassword` against a pre-computed dummy `scrypt` hash so valid vs. unknown accounts exhibit uniform response latency.

---

## 3. Device Ingestion Authentication

Simulated (and future physical) GPS devices authenticate separately from human users:
- **Headers:** `X-Device-Id: DEV-AHM-001` and `X-Device-Key: tp_dev_...`
- **Storage:** Only `api_key_prefix` (first 8 chars for admin identification) and `SHA-256(apiKey + DEVICE_KEY_PEPPER)` are persisted in `gps_devices`. Plaintext keys are shown **once** on creation or rotation.
- **Verification:** Constant-time comparison (`crypto.timingSafeEqual`) against Redis auth cache (`tp:device:auth:{deviceUid}`, TTL 120s) with PostgreSQL fallback.
- **Revocation:** Rotating or revoking a device deletes `tp:device:auth:{deviceUid}` immediately so compromised keys fail within milliseconds.

---

## 4. Role-Based Access Control (RBAC)

| Capability | `ADMIN` | `OPERATOR` | `VIEWER` |
| :--- | :---: | :---: | :---: |
| View Overview, Live Map, H3 Heatmap, Routes, Trips, Alerts | Yes | Yes | Yes |
| Acknowledge / Resolve Alerts | Yes | Yes | No (`403`) |
| Create / Update Buses & Start/Complete Trips | Yes | Yes | No (`403`) |
| Retire Buses (`DELETE`) & Create Routes | Yes | No (`403`) | No (`403`) |
| Provision Devices, Bind Buses, Rotate/Revoke Keys | Yes | No (`403`) | No (`403`) |
| Trigger Manual H3 Reconciliation | Yes | No (`403`) | No (`403`) |
| View Audit Logs (`GET /api/v1/audit-logs`) | Yes | No (`403`) | No (`403`) |
| Manage Users (`[ADV]`) | Yes | No (`403`) | No (`403`) |

---

## 5. Rate Limiting & Input Validation

### 5.1 Rate Limit Tiers & Proxy Trust
All rate limiters use `rate-limit-redis` (`tp:rl:*` prefix), and Express respects `TRUST_PROXY` (`env.TRUST_PROXY`, default `false`) so `req.ip` evaluates safely behind reverse proxies.

| Endpoint Group | Limiter / Key | Limit | Window |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/auth/login` | `authLoginLimiter`: `ip + normalized email` | 20 requests | 15 minutes |
| `POST /api/v1/auth/login` | `authLoginIpLimiter`: `req.ip` (anti-spraying backstop) | 100 requests | 15 minutes |
| `POST /api/v1/auth/refresh` | `authRefreshLimiter`: `req.ip` | 30 requests | 15 minutes |
| `POST /api/v1/telemetry/ingest` (Pre-Auth) | `ingestLimiter`: `req.ip` | 600 requests | 1 minute |
| `POST /api/v1/telemetry/ingest` (Post-Auth) | `ingestDeviceLimiter`: `req.device.deviceId` (never spoofable `X-Device-Id`) | 120 requests | 1 minute |
| General `/api/v1/*` | `apiGeneralLimiter`: `req.user.userId` (fallback `req.ip`) | 600 requests | 1 minute |

### 5.2 Zod Validation Rules
- Every endpoint attaches `validate({ params, query, body })` middleware.
- GPS coordinate bounds enforced (`latitude` ∈ `[-90, 90]`, `longitude` ∈ `[-180, 180]`, finite numbers, `NaN`/`Infinity` rejected).
- Optional operational bounding box warning/validation for Ahmedabad region (`22.8..23.3`, `72.3..72.9`) can be logged without breaking global coordinate unit tests.
- `recordedAt` must parse as valid UTC ISO date and not exceed `now + 30 seconds` or precede `now - 30 days`.

---

## 6. HTTP Security Headers, CORS & Audit Hygiene

- **Helmet:** Enables `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and Content-Security-Policy (tailored to allow OpenStreetMap tiles & Swagger UI assets on `/api/docs`).
- **CORS:** Strict origin allowlist from `CORS_ORIGIN` env var (e.g., `http://localhost:5173`), `credentials: true`.
- **Audit Log Sanitization & Attribution:** Middleware strips `password`, `passwordHash`, `refreshToken`, `accessToken`, `apiKey`, `authorization`, `x-device-key`, `x-api-key`, `secret`, `jwt`, `cookie`, and `credential` before writing `audit_logs.metadata`. Failed unauthenticated login attempts (`AUTH_LOGIN_FAILED`) are always attributed to `actorUserId: null` / `actorRole: 'ANONYMOUS'` (never to a target user's account), with `attemptedEmail` recorded in metadata.
- **Immediate User Deactivation / Role Enforcement:** `authenticateUser` checks a short-TTL Redis user-status cache (`tp:user:status:{userId}`, 30s TTL) invalidated immediately on `PATCH /users/:id`.
- **Refresh Rate Limiting:** `POST /api/v1/auth/refresh` enforces Redis-backed rate limiting (`30 req / 15 min` per IP).

---

## 7. STRIDE Threat Model Summary

| Threat | Target | Control |
| :--- | :--- | :--- |
| **Spoofing** | Fake GPS pings / Unauthorized login | Per-device hashed API keys + constant-time check; Argon2id + JWT; Socket.IO handshake auth. |
| **Tampering** | SQL injection / Malformed telemetry | Prisma & `Prisma.sql` parameterized queries; Zod strict schemas; `100kb` payload cap. |
| **Repudiation** | Unattributed alert ack or key rotation | Mandatory `audit_logs` entry with `actor_user_id`, `ip_address`, `request_id`. |
| **Information Disclosure** | Leaked device keys / stack traces / `.env` | Keys hashed with pepper; uniform error handler hides stacks; `VIEWER` blocked from audit logs. |
| **Denial of Service** | Ingestion flood / Login brute force | Multi-tier Redis-backed rate limiters; bounded pagination (`limit <= 100`); `GIST` & `BTREE` indexes. |
| **Elevation of Privilege** | `VIEWER` calling `PATCH /alerts/:id/acknowledge` | Explicit `requireRole('ADMIN', 'OPERATOR')` guard tested in Supertest RBAC suite. |
