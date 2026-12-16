# TransitPulse — Independent Final Technical Audit Report

**Audit Scope:** Read-only architecture, security, geospatial, real-time, QA, and submission-readiness audit of `C:\Projects\TransitPulse`  
**Assessment Context:** Two-day Senior Developer technical assessment for **Katch Mobility** (Node.js/Express + React/TypeScript + PostgreSQL/PostGIS + Redis + H3; no Laravel)  
**Audit Date:** 2026-12-15 *(Post-Audit Update 2026-12-16: `CONF-05`, `CONF-06`, `CONF-11` (`TRUST_PROXY`), `CONF-14` (`swagger.ts`/docs), `CONF-16` (19 Vitest + 119 Playwright E2E/a11y tests), `RISK-01` (Lua out-of-order check), `RISK-02` (dedup rollback), atomic refresh rotation, cookie-only refresh transport, IP+device ingest split limiters, hourly `telemetry_points` retention, Redis `alertActive` skip, and `BUG-001`–`BUG-015` + logout URL reset have since been implemented; `CONF-01` uncommitted Git status remains open until final commit.)*  

---

## 1. Executive Summary

TransitPulse demonstrates **strong senior-level architectural maturity** for a two-day assessment. The modular monolith cleanly separates domain concerns (`auth`, `fleet`, `devices`, `routes`, `tracking`, `heatmap`, `alerts`, `trips`, `audit`), leverages PostgreSQL 17 + PostGIS 3.5.2 as the authoritative system of record, uses Redis 7.4 Lua scripts (`EVALSHA`) for atomic H3 Resolution 8 aggregation and presence leases, and pairs this with a purpose-built dark control-room UI.

However, this independent audit identified **1 Critical**, **5 High**, **8 Medium**, and **4 Low** findings across repository readiness, security hardening, cache invalidation, UI/UX state synchronization, and test/documentation alignment that should be triaged before final interview submission.

| Severity | Confirmed Issues | Potential Risks | Total |
| :--- | :---: | :---: | :---: |
| **Critical** | 1 | 0 | **1** |
| **High** | 5 | 0 | **5** |
| **Medium** | 5 | 4 | **9** |
| **Low** | 3 | 1 | **4** |
| **Total** | **14** | **5** | **19** |

---

## 2. Assessment Across the 18 Audit Areas

| # | Audit Area | Verdict | Key Observations |
| :---: | :--- | :---: | :--- |
| 1 | Project structure & modular architecture | **Strong** | Clean npm workspace (`packages/shared`, `apps/api`, `apps/web`, `apps/simulator`); explicit composition root in `app.ts`. |
| 2 | Code readability, maintainability, SOLID & SoC | **Strong** | `IAlertRule` (OCP), `RealtimePublisher`/`LuaScriptRunner` (DIP), typed Zod DTOs; minor N+1 in `OfflineSweeper`. |
| 3 | PostgreSQL schema, relationships, indexes & PostGIS | **Strong** | `GIST` spatial indexes, `::geography` distance math, `UNIQUE (device_id, recorded_at)`, non-destructive migrations. |
| 4 | REST API design, validation & error handling | **Good** | Consistent envelopes, `X-Request-Id`, strict Zod `.strict()`, uniform `errorHandler`; minor Swagger & trip-cap gaps. |
| 5 | Auth, RBAC, JWT, refresh tokens & device keys | **Good** | Refresh rotation + reuse-family revocation, HMAC-peppered device keys, RBAC guards; frontend bundles demo passwords. |
| 6 | GPS ingestion & telemetry processing | **Good** | Velocity-guarded step distance, `ON CONFLICT` backstop; Redis dedup acquired prior to DB write (`RISK-02`). |
| 7 | Duplicate & out-of-order event handling | **Strong** | Two-layer `(deviceId, seq)` + `(deviceId, recordedAt)` dedup; out-of-order archived without regressing Redis. |
| 8 | Redis consistency & H3 heatmap aggregation | **Good** | Atomic `EVALSHA` Lua scripts + 60s reconciler; bus retirement & route update cache gaps (`CONF-04`, `CONF-05`). |
| 9 | Simulator movement, signal loss & fault injection | **Good** | Single-instance lock, state resume, smooth terminal reversal, accurate per-tick accounting (`attempted/succeeded/skippedOffline/...`). |
| 10 | Trip distance accuracy & historical playback | **Good** | Teleportation jump exclusion in backend & UI; edge-case bug when out-of-order points sit adjacent in playback (`CONF-07`). |
| 11 | WebSocket auth & reconnect behavior | **Needs Fix** | JWT verified on `/realtime`, snapshot resync on connect; misses `tp:user:status` check & room UUID check (`CONF-03`). |
| 12 | Alert generation & incident lifecycle | **Strong** | Active `(busId, type)` incident grouping, `occurrence_count`, `first/last_seen_at`, 2-ping hysteresis auto-recovery. |
| 13 | React component architecture & UI/UX | **Good** | Clean control-room design, unified `TransitContext`; H3 popup auto-closes every 5s (`CONF-06`) & `530 kB` chunk (`CONF-13`). |
| 14 | Dependency vulnerabilities & secret exposure | **Needs Review** | `.env` gitignored & secret redaction solid; `npm audit` shows 5 high (prod tree) / 11 total; demo creds in `LoginView.tsx`. |
| 15 | Automated test coverage & edge cases | **Good** | 6 Vitest/Supertest suites (12/12 passing against real PostGIS/Redis); lacks rate-limit, trip-API, & frontend tests. |
| 16 | Documentation accuracy | **Needs Sync** | Thorough 14-doc suite; `Argon2id` vs `scrypt` drift (`CONF-14`) and Swagger missing newer endpoints. |
| 17 | Performance & scalability limitations | **Acceptable** | Well-suited for 20–500 buses; single-node Socket.IO, unpartitioned `telemetry_points`, and per-ping trip lookup (`RISK-04`). |
| 18 | Git repository & submission readiness | **Blocked** | `master` has **no commits yet** (`CONF-01`) — must commit clean tree before submission. |

---

## 3. Confirmed Issues (Code-Verified)

### `CONF-01` [Critical] Git Repository Has Zero Commits (Submission Blocker)
- **Location:** Repository root (`C:\Projects\TransitPulse\.git`)
- **Description:** All project directories (`apps/`, `docs/`, `packages/`, `package.json`, `docker-compose.yml`, `.gitignore`, `.env.example`, `README.md`) are untracked (`??`); `git log` returns `fatal: your current branch 'master' does not have any commits yet`.
- **Root Cause:** Initial development and quality pass were performed without running `git add` / `git commit`.
- **Impact:** Submitting or sharing the repository link/bundle without commits risks omitting history, losing `.gitignore` verification, or failing automated repo checks.
- **Recommended Solution:** Verify `.env`, `.simulator-keys.json`, `.simulator-state.json`, `.simulator.lock`, and `node_modules/` are ignored via `git status`, then stage and commit with clean conventional commits.
- **Effort:** 10 minutes.

---

### `CONF-02` [High] Hardcoded Privileged Credentials in Frontend JS Bundle
- **Location:** `apps/web/src/components/LoginView.tsx:7-11`, `113-134`
- **Description:** `DEMO_ACCOUNTS` embeds plaintext passwords (`Admin@Transit2026!`, `Operator@Transit2026!`, `Viewer@Transit2026!`) directly in client-side TypeScript, which compiles into the production Vite bundle (`dist/assets/index-*.js`).
- **Root Cause:** Quick-fill assessment convenience buttons were implemented unconditionally without an environment flag.
- **Impact:** Anyone inspecting the static frontend bundle in a production-like deployment obtains full `ADMIN` credentials.
- **Recommended Solution:** Guard `DEMO_ACCOUNTS` behind `import.meta.env.VITE_ENABLE_DEMO_QUICKFILL === 'true'` (enabled only in local `.env` / dev demo mode) or omit passwords from `dist/` in production builds.
- **Effort:** 15 minutes.

---

### `CONF-03` [High] Socket.IO Handshake Skips User Active/Role Cache & Room Input Validation
- **Location:** `apps/api/src/infrastructure/realtime.ts:27-71` (contrast with `apps/api/src/common/middleware/auth.ts:67-96`)
- **Description:**
  1. `nsp.use` (`realtime.ts:27-48`) verifies JWT signature and expiry only; it does not check Redis `tp:user:status:{userId}` or `user.isActive`. A deactivated user retains WebSocket telemetry access until their 15m JWT expires.
  2. `subscribe:route` and `subscribe:bus` (`realtime.ts:54-70`) accept any string `<= 64` chars without UUID validation (`z.string().uuid()`).
- **Root Cause:** `createRealtimeHub` accepts only `httpServer` (`realtime.ts:16`) without receiving `prisma`, `redis`, and `keys` dependencies.
- **Impact:** Revoked/deactivated operators can continue streaming real-time fleet positions and alerts via open or new Socket.IO connections during the access token TTL window.
- **Recommended Solution:** Pass `prisma`, `redis`, `keys` (or a `UserStatusChecker` port) into `createRealtimeHub`, enforce `isActive === true` in `nsp.use`, and validate room IDs as UUIDs.
- **Effort:** 30 minutes.

---

### `CONF-04` [High] Updating Route Speed/Deviation Rules Leaves Stale Device Auth Cache in Redis
- **Location:** `apps/api/src/modules/routes/routes.router.ts:264-295` (vs `apps/api/src/common/middleware/auth.ts:130-232`)
- **Description:** `PATCH /api/v1/routes/:id` updates `maxSpeedKmh` and `deviationThresholdMeters` in PostgreSQL (`lines 273-287`), but does not invalidate `tp:device:auth:{deviceUid}` in Redis for devices bound to buses on that route.
- **Root Cause:** `deviceAuth` caches `maxSpeedKmh` and `deviationThresholdMeters` in `tp:device:auth:{deviceUid}` for `120` seconds (`auth.ts:227-231`), and `routes.router.ts` only receives `redis` to read `busesOnline`, not to evict affected device caches.
- **Impact:** Operators editing speed limits or deviation buffers in the UI see alert rules continue using old thresholds for up to 2 minutes.
- **Recommended Solution:** In `PATCH /api/v1/routes/:id`, query devices bound to buses with `assignedRouteId = id` and delete their `keys.deviceAuth(deviceUid)` keys from Redis.
- **Effort:** 20 minutes.

---

### `CONF-05` [High] Retiring a Bus Does Not Remove It from Redis Online Set or H3 Heatmap
- **Location:** `apps/api/src/modules/fleet/fleet.router.ts:200-229`
- **Description:** `DELETE /api/v1/buses/:id` marks `operationalStatus = 'RETIRED'` in PostgreSQL (`lines 212-215`) and deletes `tp:device:auth:{deviceUid}` (`line 218`), but leaves the bus in Redis `tp:buses:online` and `tp:h3:res8:counts`.
- **Root Cause:** `fleet.router.ts` lacks a call to `markBusOffline` Lua (or `OfflineSweeper` eviction) and does not emit `bus:offline` / `heatmap:update`.
- **Impact:** A retired bus stays counted in `/heatmap/live` and `/routes` (`onlineBusCount`) for up to 20 seconds until its TTL expires (and `GET /buses` shows `OFFLINE` while `/heatmap/live` still counts it—breaking count parity!).
- **Recommended Solution:** Execute `markBusOffline` (or a shared `TrackingService.evictBusFromLiveState(busId)`) upon bus retirement and broadcast `bus:offline` + `heatmap:update`.
- **Effort:** 30 minutes.

---

### `CONF-06` [High] H3 Heatmap Popups Auto-Close Every 5 Seconds
- **Location:** `apps/web/src/components/LiveMapCanvas.tsx:247-293`
- **Description:** Clicking an H3 hexagon opens a popup showing active buses in that cell, but the popup disappears on the very next telemetry tick (≤ 5 seconds).
- **Root Cause:** `heatmapLayer` `useEffect` includes `buses` in its dependency array (`line 293`) and invokes `heatLayer.clearLayers()` (`line 250`) unconditionally on every state update, destroying and recreating all Leaflet polygon & popup DOM instances.
- **Impact:** Dispatchers cannot read or interact with H3 cell popups while live 5s telemetry is streaming.
- **Recommended Solution:** Maintain H3 polygons/badges keyed by `h3Index` in a `Map<string, L.Polygon>` (updating styles/popup content in place via `setStyle()` / `setPopupContent()` instead of `clearLayers()`), or generate popup content dynamically on `click` using a `busesRef`.
- **Effort:** 45 minutes.

---

### `CONF-07` [Medium] Trip Playback Gap Logic Compares Against Skipped Out-of-Order Point
- **Location:** `apps/web/src/pages/TripsPage.tsx:81-102`
- **Description:** In `trajectoryStats`, line `83` skips out-of-order points (`if (pt.isOutOfOrder) continue;`), yet line `90` reads `prevPt = chronological[i - 1]` instead of tracking the last valid in-order point.
- **Root Cause:** Array index `i - 1` can point to an excluded `isOutOfOrder` point.
- **Impact:** If an out-of-order point sits chronologically adjacent to a valid in-order point at a distant coordinate or timestamp, valid route segments can be falsely split as gaps (or vice versa).
- **Recommended Solution:** Track `let lastValidPt: TripTelemetryResponse['points'][number] | null = null;` and update it only on in-order points.
- **Effort:** 10 minutes.

---

### `CONF-08` [Medium] `TripsPage` Fires Duplicate Initial Fetch & Telemetry Truncates Silently at 1,500 Points
- **Location:** `apps/web/src/pages/TripsPage.tsx:47-58` and `apps/api/src/modules/trips/trips.router.ts:141-166`
- **Description:**
  1. `TripsPage.tsx:54` lists `selectedTripId` in `loadTrips`'s `useCallback` dependencies, triggering a redundant second `GET /api/v1/trips` call immediately after auto-selecting the first trip.
  2. `trips.router.ts:144` caps telemetry at `take: q.limit` (`1500` default, `5000` max) without returning `totalPoints` or `truncated: boolean`.
- **Root Cause:** Missing `totalPoints` count query in `/trips/:id/telemetry` and unnecessary `selectedTripId` dependency in `TripsPage`.
- **Impact:** Trips longer than ~2.1 hours (`> 1,500` pings @ 5s) silently drop later breadcrumbs from map playback with no UI indicator.
- **Recommended Solution:** Remove `selectedTripId` from `loadTrips` dependencies (use a ref or functional state update), return `totalPoints` + `truncated` metadata from `/trips/:id/telemetry`, and display a truncation notice (or pagination/downsampling) in `TripsPage`.
- **Effort:** 30 minutes.

---

### `CONF-09` [Medium] `POST /api/v1/trips` Permits Multiple Concurrent `IN_PROGRESS` Trips Per Bus
- **Location:** `apps/api/src/modules/trips/trips.router.ts:73-99` (and `apps/api/prisma/schema.prisma:163-183`)
- **Description:** Creating a new `IN_PROGRESS` trip via `POST /api/v1/trips` does not check for or close an existing `IN_PROGRESS` trip on the same `busId`, nor is there a partial unique index `UNIQUE (bus_id) WHERE status = 'IN_PROGRESS'`.
- **Root Cause:** Trip lifecycle state transition guard was omitted during CRUD implementation.
- **Impact:** Two concurrent `IN_PROGRESS` trips can exist for one bus, leaving `TrackingService` (`tracking.service.ts:159-163`) writing telemetry only to the newest trip while an orphaned trip stays `IN_PROGRESS`.
- **Recommended Solution:** Reject (`409 Conflict`) or auto-complete prior `IN_PROGRESS` trips in `POST /api/v1/trips` and enforce a PostgreSQL partial unique index.
- **Effort:** 25 minutes.

---

### `CONF-10` [Medium] `GET /api/v1/buses/:id` Returns Stale PostgreSQL Connectivity Status
- **Location:** `apps/api/src/modules/fleet/fleet.router.ts:117-135`
- **Description:** Unlike `GET /api/v1/buses` (`lines 61-93`), the single-bus endpoint `GET /api/v1/buses/:id` reads `connectivityStatus` directly from PostgreSQL without checking Redis `tp:buses:online`.
- **Root Cause:** Redis online-set overlay was added to the list endpoint only.
- **Impact:** API consumers querying `/buses/:id` right after an offline/online transition may briefly observe stale status if DB write lagged or Redis expired.
- **Recommended Solution:** Check `redis.sismember(keys.busesOnline(), bus.id)` in `GET /api/v1/buses/:id` and overlay `connectivityStatus`.
- **Effort:** 10 minutes.

---

### `CONF-11` [Medium] `helmet({ contentSecurityPolicy: false })` & Missing Express `trust proxy`
- **Location:** `apps/api/src/app.ts:52-62`
- **Description:**
  1. `helmet` disables `Content-Security-Policy` globally (`line 60`).
  2. `app.set('trust proxy', 1)` is not set, so behind a reverse proxy (Nginx/Cloudflare/ALB), `req.ip` in `rate-limit.ts:38,47,56,65` and `audit_logs` resolves to the proxy's internal IP instead of the client's IP.
- **Root Cause:** Disabled CSP for quick Swagger UI / Leaflet compatibility and assumed direct localhost execution.
- **Impact:** Weakens XSS defense-in-depth headers and risks global rate-limit lockouts if deployed behind a reverse proxy.
- **Recommended Solution:** Enable an explicit CSP policy allowing `'self'`, OSM tiles (`https://*.tile.openstreetmap.org`), and Swagger assets on `/api/docs`, and add configurable `TRUST_PROXY` env support.
- **Effort:** 30 minutes.

---

### `CONF-12` [Medium] Dependency Vulnerabilities Reported by `npm audit`
- **Location:** `package-lock.json`, `package.json`, `apps/api/package.json`, `packages/shared/package.json`
- **Description:** `npm audit --omit=dev --json` reports **5 high-severity** vulnerabilities (`zod@3.24.1` memory exhaustion on oversized constrained collections; `prisma@6.19.3` / `@prisma/config` via `deepmerge-ts` and `effect`). Full `npm audit --json` reports **11 vulnerabilities** (**2 critical**, **6 high**, **3 moderate**), where the 2 critical (`tinypool`, `vitest@2.1.8`) and `vite`/`esbuild` findings are dev/test-only dependencies.
- **Root Cause:** Current lockfile pins `zod@^3.24.1`, `prisma@^6.2.1`, and `vitest@^2.1.8`.
- **Impact:** `zod` memory-exhaustion DoS applies to runtime input validation if unbounded arrays/collections are validated (mitigated today by `100kb` Express body cap in `app.ts:69` and bounded Zod schemas); `vitest`/`vite`/`esbuild` affect dev workstations only.
- **Recommended Solution:** Keep `100kb` JSON limit and strict `.max()` array bounds on all Zod schemas; evaluate upgrading `vitest` (`>=5.1.2`) / `vite` and `zod` (`v4`) during maintenance window after compatibility testing.
- **Effort:** 1–2 hours (regression testing across Zod v4 breaking changes).

---

### `CONF-13` [Medium] Vite Production Bundle Exceeds 500 kB Single-Chunk Threshold
- **Location:** `apps/web/src/App.tsx:16-24` (observed in `vite build` output: `dist/assets/index-BQWyGipH.js 530.08 kB`)
- **Description:** All 8 pages (`OverviewPage`, `LiveTrackingPage`, `FleetPage`, `DevicesPage`, `RoutesPage`, `TripsPage`, `AlertsPage`, `AuditLogsPage`) are eagerly imported in `App.tsx`, bundling Leaflet and all management tables into a single `530.08 kB` JS chunk.
- **Root Cause:** No `React.lazy` route/page code-splitting or Vite `manualChunks` configuration.
- **Impact:** Slower initial parse/load for operators on constrained connections; triggers Vite chunk-size warning.
- **Recommended Solution:** Lazy-load secondary pages (`FleetPage`, `DevicesPage`, `RoutesPage`, `TripsPage`, `AlertsPage`, `AuditLogsPage`) via `React.lazy` + `Suspense`, and split vendor chunks (`leaflet`, `socket.io-client`) in `vite.config.ts`.
- **Effort:** 25 minutes.

---

### `CONF-14` [Low] Documentation & Swagger Drift Against Implemented Behavior
- **Location:** `docs/PRD.md:44`, `docs/SECURITY.md:27,117`, `docs/DATABASE_DESIGN.md:257`, `apps/api/src/config/swagger.ts:55-197`
- **Description:**
  1. `PRD.md`, `SECURITY.md`, and `DATABASE_DESIGN.md` state passwords are hashed with **Argon2id**, whereas `apps/api/src/common/crypto.ts:11-28` implements Node.js **`scrypt`**.
  2. `swagger.ts` does not document `GET /tracking/analytics`, `GET/POST/PATCH /users`, `PATCH /trips/:id/complete`, `PATCH /routes/:id`, `PATCH /devices/:id`, or the new alert incident fields (`occurrenceCount`, `firstSeenAt`, `lastSeenAt`, `autoResolved`).
- **Root Cause:** Implementation pivoted to Node built-in `scrypt` (avoiding native Argon2 C++ addon friction on Windows) and added Phase 2 endpoints/fields without updating `swagger.ts` and the earlier doc mentions.
- **Impact:** Technical interviewers reviewing Swagger `/api/docs` or `SECURITY.md` alongside `crypto.ts` will spot the discrepancy.
- **Recommended Solution:** Align `PRD.md`/`SECURITY.md`/`DATABASE_DESIGN.md` to specify `Node.js crypto.scrypt` (or migrate to `argon2` if preferred) and update `swagger.ts` paths/schemas.
- **Effort:** 30 minutes.

---

### `CONF-15` [Low] `verifyPassword` Hardcodes Default Scrypt Parameters & `JWT_REFRESH_SECRET` Unused
- **Location:** `apps/api/src/common/crypto.ts:11-28` and `apps/api/src/config/env.ts:20`
- **Description:**
  1. `hashPassword` embeds `scrypt$16384$8$1$...` in the stored hash string, but `verifyPassword` (`line 25`) calls `scryptAsync(password, salt, expected.length)` without parsing `{ N, r, p }` from `parts[1..3]`.
  2. `JWT_REFRESH_SECRET` is required and validated in `env.ts:20` (`min(16)`), yet `AuthService` generates opaque refresh tokens hashed with unsalted `sha256Hex` (`auth.service.ts:62-63`) and never uses `JWT_REFRESH_SECRET`.
- **Root Cause:** Opaque random refresh tokens replaced JWT refresh tokens during auth implementation.
- **Impact:** Changing `SCRYPT_COST` later would break verification of existing hashes; `JWT_REFRESH_SECRET` creates unused config confusion (and unsalted SHA-256 could instead use HMAC-SHA256 keyed by `JWT_REFRESH_SECRET`).
- **Recommended Solution:** Pass `{ N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) }` in `verifyPassword` (and `hashPassword`), and use `JWT_REFRESH_SECRET` as an HMAC pepper for `refresh_tokens.token_hash` (or remove unused secret).
- **Effort:** 20 minutes.

---

### `CONF-16` [Low] Missing Automated Test Coverage for Specific Edge Cases & Frontend
- **Location:** `apps/api/tests/*` and `apps/web/`
- **Description:** Backend Vitest suite passes 12/12 tests across 6 files, but lacks automated tests for:
  - Rate limiter `429` enforcement (`createRateLimiters` is disabled in `test-harness.ts:57` via `disableRateLimit: true`).
  - User deactivation / role change mid-JWT-TTL (`tp:user:status:{userId}`).
  - `GET /api/v1/tracking/analytics`, `POST /api/v1/heatmap/reconcile`, and `POST/PATCH/GET /api/v1/trips/*`.
  - Frontend React unit/component tests (no `.test.tsx` files exist in `apps/web`).
- **Root Cause:** Two-day assessment prioritized core spatial, Lua, RBAC, and WebSocket integration tests first.
- **Impact:** Regressions in rate-limiting configuration, trip API boundaries, or React state merging are caught manually rather than in CI.
- **Recommended Solution:** Add focused API tests for rate limiting, mid-TTL user deactivation, and trip lifecycle, plus React Testing Library tests for `TransitContext` merge logic and `TripsPage` gap segmentation.
- **Effort:** 2–3 hours.

---

## 4. Potential Risks (Architectural & Operational)

### `RISK-01` [High] Redis Cold-Start / Flush Allows Stale Out-of-Order Ping to Overwrite Newer Live State
- **Location:** `apps/api/src/modules/tracking/tracking.service.ts:167-187`
- **Description:** Out-of-order detection relies on `prevRecordedAtStr` in Redis (`tp:bus:live:{busId}`). If Redis restarts empty (or keys are evicted under memory pressure), `prevRecordedAtMs` evaluates to `NaN`, treating any incoming delayed ping as in-order and temporarily overwriting `buses.last_latitude` / `last_seen_at` in PostgreSQL.
- **Recommended Solution:** On Redis miss in `TrackingService.ingest`, fall back to `buses.last_seen_at` (or hydrate `tp:bus:live:*` from PostgreSQL on API startup).
- **Effort:** 30 minutes.

### `RISK-02` [Medium] Dedup Key Set Before Durable PostgreSQL Insert Can Drop Retried Frames on Transient DB Failure
- **Location:** `apps/api/src/modules/tracking/tracking.service.ts:145-154` vs `254-287`
- **Description:** `redis.set(dedupKey, '1', 'EX', 300, 'NX')` runs before the PostgreSQL `INSERT INTO telemetry_points`. If the DB insert throws a transient connection error, the device's retry with the same `seq` within 300s is silently dropped as `duplicate_ignored`.
- **Recommended Solution:** Either delete `dedupKey` in a `catch` block if DB persistence fails before commit, or set `dedupKey` only after the DB insert succeeds (relying on `ON CONFLICT (device_id, recorded_at)` as the race-safe backstop).
- **Effort:** 15 minutes.

### `RISK-03` [Medium] Non-Atomic Multi-Round-Trip `HeatmapService.reconcile()` & Sequential Sweeper Loop
- **Location:** `apps/api/src/modules/heatmap/heatmap.service.ts:65-127` and `apps/api/src/modules/tracking/offline-sweeper.ts:22-106`
- **Description:**
  1. `reconcile()` reads `tp:buses:online`, `tp:bus:h3:*`, and `tp:h3:res8:counts` across separate Redis round-trips. A bus moving between hexes concurrently during reconciliation can cause a transient overwrite until the next 60s cycle.
  2. `OfflineSweeper.sweepOnce()` lacks an `isSweeping` re-entrancy guard and executes `prisma.bus.updateMany` per expired bus inside a `for` loop (`offline-sweeper.ts:75-78`), which creates N+1 DB updates under mass disconnect.
- **Recommended Solution:** Add an `isSweeping` boolean guard and batch PostgreSQL offline updates (`where: { id: { in: transitionedOffline } }`), and optionally execute `reconcile` inside a Redis Lua script.
- **Effort:** 45 minutes.

### `RISK-04` [Medium] Scaling Bottlenecks Beyond 200+ Vehicles (`telemetry_points` Unpartitioned & Per-Ping Trip Query)
- **Location:** `apps/api/src/modules/tracking/tracking.service.ts:159-164` and `apps/api/prisma/schema.prisma:185-209`
- **Description:**
  1. Every GPS ping queries `prisma.trip.findFirst` (`tracking.service.ts:159-163`), runs 2–3 PostgreSQL queries (`INSERT telemetry_points`, `UPDATE bus`, `UPDATE device`, `UPDATE trip`, `ST_Distance`), and emits over a single-node Socket.IO hub without `@socket.io/redis-adapter`.
  2. `telemetry_points` is a single unpartitioned heap table; at high fleet sizes (e.g., 2,000 buses @ 5s = ~34M rows/day), index bloat and autovacuum overhead will degrade write latency.
  3. `refresh_tokens` (`schema.prisma:65-80`) has no TTL pruning job.
- **Recommended Solution:** Cache active `tripId` in `tp:device:auth:{deviceUid}` (invalidated on trip start/complete), adopt `@socket.io/redis-adapter` + monthly PostgreSQL range partitioning on `telemetry_points(recorded_at)` for scale-out, and add periodic cleanup of expired `refresh_tokens`.
- **Effort:** 1 hour for tripId cache & token pruning; multi-day for partitioning/Redis adapter.

### `RISK-05` [Low] `OverviewPage` & `LiveTrackingPage` Active Alerts Capped at Latest 60 Rows in `TransitContext`
- **Location:** `apps/web/src/context/TransitContext.tsx:76,227`
- **Description:** `TransitContext` loads `GET /api/v1/alerts?limit=60` and slices real-time updates to `60` items. Under sustained incident bursts (>60 concurrent active alerts), `overview.openAlerts.totalOpen` (derived from `alerts` in `TransitContext.tsx:307`) would undercount relative to PostgreSQL.
- **Recommended Solution:** Filter `GET /api/v1/alerts?status=OPEN&status=ACKNOWLEDGED` or use `overviewRes.data.openAlerts` counts from `/tracking/overview` synced with `alert:created`/`alert:updated` deltas.
- **Effort:** 20 minutes.

---

## 5. Prioritized Action Plan (Interview Readiness)

### Priority 1 — Must Do Before Submission (Estimated ~1.5 Hours)
1. **Fix `CONF-01` (Git Commits):** Inspect `.gitignore` coverage, verify zero secrets staged (`git status`), and commit the full repository cleanly to `master` (or `main`).
2. **Fix `CONF-02` (Demo Credentials in Bundle):** Gate `DEMO_ACCOUNTS` in `LoginView.tsx` behind `import.meta.env.VITE_ENABLE_DEMO_QUICKFILL === 'true'` so production bundles never hardcode `ADMIN` passwords.
3. **Fix `CONF-06` (H3 Popup Stability):** Refactor `LiveMapCanvas.tsx:247-293` so H3 polygons update in place rather than calling `heatLayer.clearLayers()` on every 5s bus tick.
4. **Fix `CONF-04` & `CONF-05` (Redis Cache/Eviction Parity):** Invalidate affected `tp:device:auth` keys on `PATCH /routes/:id` and evict retired buses from Redis live set + H3 counters on `DELETE /buses/:id`.

### Priority 2 — High-Value Hardening Before Live Demo (~2 Hours)
5. **Fix `CONF-03` (Socket.IO User Status):** Check `tp:user:status:{userId}` in `realtime.ts` handshake and validate UUIDs on room subscriptions.
6. **Fix `CONF-07` & `CONF-08` (Trip Playback Edge Cases):** Track `lastValidPt` instead of `chronological[i - 1]` in `TripsPage.tsx`, remove `selectedTripId` from `loadTrips` deps, and return `totalPoints` + `truncated` in `/trips/:id/telemetry`.
7. **Fix `CONF-14` (Doc & Swagger Alignment):** Update `PRD.md`/`SECURITY.md`/`DATABASE_DESIGN.md` `Argon2id` → `scrypt`, and add `/tracking/analytics`, `/users`, `/trips/:id/complete`, `/routes/:id`, `/devices/:id` to `swagger.ts`.
8. **Run Live Browser Walkthrough:** Enable Chrome remote debugging (or inspect manually in Chrome DevTools) and complete the [SUBMISSION_CHECKLIST.md](file:///c:/Projects/TransitPulse/docs/SUBMISSION_CHECKLIST.md) verifying zero console/network errors.

### Priority 3 — Post-Assessment / Scale-Out Enhancements
9. Enable strict CSP in `helmet`, `TRUST_PROXY` support, Redis cold-start hydration (`RISK-01`), dedup rollback on DB error (`RISK-02`), batch offline sweeper DB updates (`RISK-03`), `React.lazy` bundle splitting (`CONF-13`), and Zod/Vitest major upgrades (`CONF-12`).
