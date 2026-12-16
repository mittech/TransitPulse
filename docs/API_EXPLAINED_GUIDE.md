# TransitPulse — API Guide (What Every Endpoint Does & Why We Need It)

> **Purpose:** This standalone API reference explains every REST endpoint and WebSocket event in plain language—covering **what** it does, **why** it is needed in a real-time transit system, **who** can call it, **what happens in PostgreSQL/Redis**, and **where it reflects in the UI**.
>
> **Interactive Docs:** When the API is running, open `http://localhost:4000/api/docs` for Swagger UI or `http://localhost:4000/api/docs.json` for the raw OpenAPI spec.

---

## 1. How Requests, Responses & Security Work

### Two Authentication Channels
1. **Human Portal Users (`ADMIN`, `OPERATOR`, `VIEWER`):**
   - Send `Authorization: Bearer <accessToken>` on every protected request (plus `HttpOnly` cookie `tp_refresh_token` for `/auth/refresh`).
2. **Simulated / Onboard GPS Devices:**
   - Send `X-Device-Id: DEV-AHM-001` and `X-Device-Key: tp_dev_...` on `POST /api/v1/telemetry/ingest`.
   - Devices **cannot** read fleet lists, audit logs, or user data; they can only submit their own GPS telemetry.

### Standard Response Envelopes
- **Success:** `{ "data": ..., "pagination"?: { page, limit, total, totalPages }, "meta": { "requestId": "req_...", "simulated": true } }`
- **Error:** `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details"?: [...], "requestId": "req_..." } }`
- Every response includes `X-Request-Id` so support/engineers can trace any error directly in server logs and `audit_logs`.

---

## 2. Health & Documentation Endpoints (Public)

| Endpoint | Who | What It Does | Why We Need It |
| :--- | :---: | :--- | :--- |
| `GET /api/v1/health` | Public | Returns `{ status: "ok", uptimeSeconds }`. | Fast liveness check to verify the Node.js HTTP process is alive. |
| `GET /api/v1/health/ready` | Public | Runs `SELECT PostGIS_Version()` on PostgreSQL and `PING` on Redis. | Readiness check proving database, PostGIS spatial extension, and Redis are actually reachable before sending traffic (returns `503` if down). |
| `GET /api/docs` & `/api/docs.json` | Public | Serves Swagger UI and OpenAPI JSON. | Lets interviewers, frontend developers, and QA testers inspect and test endpoints interactively. |

---

## 3. Authentication & User Management (`/api/v1/auth`, `/api/v1/users`)

### `POST /api/v1/auth/login`
- **Access:** Public (Rate-limited: `20 req / 15 min` per IP+email + `100 req / 15 min` per IP).
- **What it does:** Verifies email & password (`scrypt`, using a pre-computed dummy hash on unknown emails for constant timing), issues a `15-minute` pinned `HS256` JWT access token + `7-day` opaque refresh token (`HttpOnly` cookie only, omitted from JSON), updates `last_login_at`, and writes `AUTH_LOGIN_SUCCESS` or `AUTH_LOGIN_FAILED` (attributed to `ANONYMOUS`) to `audit_logs`.
- **Why we need it:** Protects operational controls with strong credential verification and brute-force rate limiting while keeping audit attribution forensically accurate.
- **UI Reflection:** Transitions from `LoginView` into the Control Room shell.

### `POST /api/v1/auth/refresh`
- **Access:** Public with valid `tp_refresh_token` `HttpOnly` cookie (or `req.body.refreshToken` for non-browser CLI clients; rate-limited `30 req / 15 min` per IP).
- **What it does:** Atomically revokes the current refresh token (`updateMany` where `revokedAt: null`), issues a fresh rotated cookie + `15m` JWT (omitting `refreshToken` from JSON). If concurrent or replayed reuse occurs (`count !== 1`), **revokes the entire token family** in PostgreSQL & Redis (`AUTH_REFRESH_REUSE_DETECTED`).
- **Why we need it:** Short-lived 15m JWTs limit exposure if leaked, while refresh rotation detects stolen refresh tokens immediately without forcing users to re-type passwords every 15 minutes.
- **UI Reflection:** Runs silently in `api/client.ts` on page reload or `401` retry.

### `POST /api/v1/auth/logout`
- **Access:** Any authenticated user.
- **What it does:** Revokes the user's refresh token family, clears the `HttpOnly` cookie, and records `AUTH_LOGOUT` in `audit_logs`.
- **Why we need it:** Ensures signing out invalidates future session refreshes cleanly.

### `GET /api/v1/auth/me`
- **Access:** Any authenticated user.
- **What it does:** Returns current user ID, email, full name, role, and active status.
- **Why we need it:** Lets clients verify current session identity and role permissions.

### `GET / POST / PATCH /api/v1/users`
- **Access:** `ADMIN` only.
- **What it does:** Lists, creates, updates roles (`ADMIN`/`OPERATOR`/`VIEWER`), or deactivates users. Deactivating or changing a role revokes active refresh tokens and clears Redis `tp:user:status:{userId}` so access stops immediately.
- **Why we need it:** Provides administrative lifecycle control without requiring database console edits.

---

## 4. GPS Telemetry Ingestion (`/api/v1/telemetry/ingest`)

### `POST /api/v1/telemetry/ingest`
- **Access:** Authenticated GPS Device (`X-Device-Id` + `X-Device-Key`; pre-auth IP rate-limit `600 req / min`, post-`deviceAuth` limit `120 req / min` keyed by verified `req.device.deviceId`).
- **What it does:**
  1. Validates GPS payload with Zod (`recordedAt`, `seq`, `latitude`, `longitude`, `speedKmh`, `heading`, optional `accuracyMeters`/`ignition`, rejecting future skew `> 30s`, payloads `> 100kb` with `413 PAYLOAD_TOO_LARGE`, and boundary violations with `400 VALIDATION_ERROR`).
  2. Acquires Redis deduplication (`tp:ingest:dedup:{deviceId}:{seq}`), rolled back (`DEL`) if an unexpected DB error aborts processing before commit, with PostgreSQL `UNIQUE (device_id, recorded_at)` backstop. Duplicate retries return `200 { status: "duplicate_ignored" }`.
  3. Checks monotonic ordering inside atomic Redis Lua (`update_bus_live_and_h3.lua` returns `{-1}` if older `lastRecordedAt` or equal timestamp with `seq <= stored seq`, with a TS fast pre-check). Late frames return `202 { status: "out_of_order_archived" }` and save to `telemetry_points` (`is_out_of_order = true`) without regressing live state.
  4. Computes validated segment distance (rejecting teleportation jumps `> 2,000 m`, `> 120s`, or `> 130 km/h` implied speed).
  5. Inserts `telemetry_points` (PostGIS `Point 4326`), executes atomic Redis Lua (`update_bus_live_and_h3.lua`) to update live state + 20s TTL + H3 cell counts, updates `buses` & `trips`, runs Overspeed + PostGIS `ST_Distance` Route Deviation checks, and pushes Socket.IO events.
- **Why we need it:** This is the heart of TransitPulse—turning raw noisy GPS frames into clean, duplicate-free, spatially indexed real-time intelligence.
- **UI Reflection:** Moves bus icons on the Live Map, updates H3 hexagons, increments trip stats, and triggers live alert cards.

---

## 5. Live Tracking, Analytics & H3 Heatmap (`/api/v1/tracking/*`, `/api/v1/heatmap/*`)

| Endpoint | Who | What It Does | Why We Need It |
| :--- | :---: | :--- | :--- |
| `GET /api/v1/tracking/live` | All Roles | Returns current live state of all non-retired buses by merging PostgreSQL metadata with Redis `tp:buses:online` and `tp:bus:live:*` hashes. | Hydrates the Live Map immediately on page load or WebSocket reconnect without querying heavy `telemetry_points` history. |
| `GET /api/v1/tracking/overview` | All Roles | Returns fleet counts (total/online/offline), active trips, mean fleet speed, open alert counts, active H3 cells, and per-route summaries. | Gives operators a single-call executive snapshot of fleet health. |
| `GET /api/v1/tracking/analytics?minutes=60` | All Roles | Queries PostgreSQL `telemetry_points` and `alerts` grouped into 5-minute buckets (avg speed, max speed, sample count, alert counts). | Powers the Overview Dashboard trend chart using **real stored telemetry** rather than fabricated demo numbers. |
| `GET /api/v1/tracking/buses/:busId` | All Roles | Returns full bus details, bound device, latest trip stats, last 10 alerts, and last 25 GPS breadcrumbs. | Populates the slide-over **Vehicle Telemetry Drawer** when clicking any bus. |
| `GET /api/v1/heatmap/live` | All Roles | Reads `tp:h3:res8:counts` from Redis and converts each H3 cell ID into `[lat, lng]` center and polygon boundary coordinates. | Renders the H3 hexagonal bus density overlay on Leaflet without scanning historical tables. |
| `POST /api/v1/heatmap/reconcile` | `ADMIN` | Recomputes expected H3 counts from `tp:buses:online` and repairs any Redis count drift; logs `HEATMAP_RECONCILED`. | Gives administrators an explicit self-healing tool to guarantee `SUM(H3 counts) === Online Buses`. |

---

## 6. Fleet & GPS Device Management (`/api/v1/buses`, `/api/v1/devices`)

### Fleet Endpoints (`/api/v1/buses`)
- `GET /api/v1/buses` (All Roles): Paginated bus list overlaid with live Redis `ONLINE`/`OFFLINE` status + summary counts. Powers **Fleet Management**.
- `GET /api/v1/buses/:id` (All Roles): Single bus details.
- `POST /api/v1/buses` (`ADMIN` / `OPERATOR`): Registers a new bus and logs `BUS_CREATED`.
- `PATCH /api/v1/buses/:id` (`ADMIN` / `OPERATOR`): Updates metadata, operational status (`ACTIVE`/`MAINTENANCE`/`RETIRED`), or `assignedRouteId`; invalidates that bus's Redis device auth cache and logs `BUS_UPDATED`.
- `DELETE /api/v1/buses/:id` (`ADMIN` only): Soft-retires bus (`RETIRED`) while preserving historical trips/telemetry, invalidates device auth cache, and logs `BUS_RETIRED`.

### GPS Device Endpoints (`/api/v1/devices`)
- `GET /api/v1/devices` (All Roles): Lists devices with masked `apiKeyPrefix` (`tp_dev_...`), status, bound bus, and last heartbeat (never exposes key hashes).
- `POST /api/v1/devices` (`ADMIN` only): Provisions a device, hashes key with `DEVICE_KEY_PEPPER`, logs `DEVICE_PROVISIONED`, and returns the plaintext API key **once**.
- `PATCH /api/v1/devices/:id` (`ADMIN` only): Changes status (`ACTIVE`/`SUSPENDED`/`REVOKED`) or binds/unbinds `busId`; clears Redis `tp:device:auth` cache immediately.
- `POST /api/v1/devices/:id/rotate-key` (`ADMIN` only): Replaces the API key hash, purges Redis auth cache so old key stops working instantly, logs `DEVICE_KEY_ROTATED`, and returns the new key **once**.
- **Why separated from `/buses`?** Hardware units fail, get swapped across buses, or have keys compromised independently of the physical bus vehicle record.

---

## 7. Routes & Stops (`/api/v1/routes`)

| Endpoint | Who | What It Does | Why We Need It |
| :--- | :---: | :--- | :--- |
| `GET /api/v1/routes` | All Roles | Returns all routes with GeoJSON `LineString` (via `ST_AsGeoJSON`), PostGIS length in meters, ordered stops, thresholds, and live `onlineBusCount` from Redis. | Draws the 5 Ahmedabad corridors and stops on the map and populates the Routes page & Corridor Matrix. |
| `GET /api/v1/routes/:id` | All Roles | Returns single route GeoJSON, stops, and live online bus count. | Focused corridor inspection. |
| `POST /api/v1/routes` | `ADMIN` | Creates a new route with PostGIS `LineString`, computes `ST_Length(::geography)`, and inserts ordered stops. | Allows adding new corridors dynamically without manual SQL. |
| `PATCH /api/v1/routes/:id` | `ADMIN` / `OPERATOR` | Updates route name, color, `maxSpeedKmh`, `deviationThresholdMeters`, or `isActive`; logs `ROUTE_UPDATED`. | Lets dispatchers tune speed limits and corridor deviation sensitivity per route. |

---

## 8. Trips & Historical Breadcrumbs (`/api/v1/trips`)

| Endpoint | Who | What It Does | Why We Need It |
| :--- | :---: | :--- | :--- |
| `GET /api/v1/trips` | All Roles | Paginated trips filterable by `busId`, `routeId`, and `status`. | Populates the **Trip History** list. |
| `POST /api/v1/trips` | `ADMIN` / `OPERATOR` | Starts/schedules a trip for a bus on a route and logs `TRIP_STARTED`. | Explicitly bounds a vehicle's journey for distance, speed, and alert accounting. |
| `PATCH /api/v1/trips/:id/complete` | `ADMIN` / `OPERATOR` | Marks trip `COMPLETED`, sets `endedAt`, and logs `TRIP_COMPLETED`. | Closes out a shift or completed run cleanly. |
| `GET /api/v1/trips/:id/telemetry` | All Roles | Returns trip summary, planned route GeoJSON, and chronological GPS points (`ORDER BY recorded_at ASC`). | Powers the **Trip History Replay** map comparing planned route vs. actual driven breadcrumbs. |

---

## 9. Alerts & Audit Logs (`/api/v1/alerts`, `/api/v1/audit-logs`)

### Alerts (`/api/v1/alerts`)
- `GET /api/v1/alerts` (All Roles): Paginated incidents filterable by `busId`, `type`, `severity`, `status`, and `from`/`to` dates, returning status & severity summary counts in `meta.summary`.
- `PATCH /api/v1/alerts/:id/acknowledge` (`ADMIN` / `OPERATOR`): Marks `OPEN → ACKNOWLEDGED`, records `acknowledgedBy`/`acknowledgedAt`, emits Socket.IO `alert:updated`, and logs `ALERT_ACKNOWLEDGED`.
- `PATCH /api/v1/alerts/:id/resolve` (`ADMIN` / `OPERATOR`): Marks `RESOLVED` with optional `resolutionNote`, emits `alert:updated`, and logs `ALERT_RESOLVED`.
- **Why we need it:** Gives dispatchers an accountable incident triage workflow instead of read-only warning banners.

### Audit Logs (`/api/v1/audit-logs`)
- `GET /api/v1/audit-logs` (`ADMIN` only — `403` for `OPERATOR` and `VIEWER`): Paginated query over immutable security & mutation events filterable by `action`, `resourceType`, `actorUserId`, and `from`/`to` dates. All sensitive fields (`password`, `token`, `apiKey`, etc.) are redacted before storage.
- **Why we need it:** Provides forensic accountability (*who did what, when, from which IP, and under which `requestId`*) required for enterprise transit & security audits.

---

## 10. Real-Time Socket.IO Events (`/realtime` Namespace)

Clients connect to `/realtime` with `{ auth: { token: accessJwt } }` and automatically join `fleet:all` (with optional `subscribe:route` and `subscribe:bus` rooms).

| Event | Trigger | Why We Need It |
| :--- | :--- | :--- |
| `bus:telemetry` | Valid in-order GPS ping | Updates bus position, speed, and heading on maps immediately without polling. |
| `bus:online` | First ping for an offline bus | Transitions bus status pill and counters to `ONLINE` in real time. |
| `bus:offline` | 20s presence TTL expired in Offline Sweeper | Immediately dims bus marker to `OFFLINE` and updates header/overview counters. |
| `heatmap:update` | Bus changes H3 hex or goes offline | Updates only changed/removed hexagons instead of re-downloading the entire city grid. |
| `alert:created` | New overspeed or deviation incident opens | Pops new incident straight into Overview & Live Tracking triage feeds. |
| `alert:updated` | Occurrence count rises, auto-recovers, or operator acks/resolves | Keeps all open browser tabs synchronized on incident status and `×Occurrences`. |
