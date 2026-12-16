# TransitPulse — Automated Testing Strategy

---

## 1. Objectives & Stack

- **Test Runners:** **Vitest** (unit, integration, concurrency) + **Supertest** (HTTP API & RBAC contract tests) + **Playwright** + `@axe-core/playwright` (cross-browser UI, RBAC, API, WebSocket, responsive, and WCAG 2.0 AA accessibility E2E).
- **Target:** Fast, deterministic verification of the trickiest engineering guarantees in a 2-day build—specifically ingestion idempotency, atomic Lua out-of-order safety, H3 Lua atomicity, PostGIS deviation math, offline expiration, telemetry retention, RBAC enforcement, and real-time browser synchronization.

---

## 2. Testing Pyramid

| Layer | Scope | Dependencies | Execution Speed |
| :--- | :--- | :--- | :--- |
| **Unit Tests** | Zod schemas, JWT helpers, H3 cell calculation, overspeed rule logic, audit sanitizer, simulator kinematics | None (pure functions / mocks) | `< 1s` |
| **Integration Tests (API + DB + Redis)** | REST endpoints via Supertest, Prisma + PostGIS `ST_Distance`, Redis Lua scripts, refresh token rotation, RBAC | Existing `transitpulse` Postgres & Redis (isolated test DB/schema or cleanup hooks + `tp_test:` Redis prefix) | `~5–10s` |
| **Concurrency & Resilience Tests** | Parallel H3 moves (`Promise.all`), concurrent ping vs. offline sweeper race, duplicate burst | Redis + TrackingEngine | `~2s` |
| **WebSocket Tests** | Socket.IO JWT (`HS256`) auth rejection vs. receipt of `bus:telemetry`, `bus:offline`, `alert:created` | Express + Socket.IO test server | `~2s` |
| **E2E & Accessibility (`tests/e2e/`)** | Playwright across `chromium`, `firefox`, `webkit`, `mobile-chrome`, `tablet` (UI flows, Page Object Model, real-time Socket.IO, API specs, `@axe-core/playwright`) | Running API, simulator, Vite web app | `~2m` |

---

## 3. Critical Test Scenarios Matrix

### 3.1 GPS Ingestion, Trip Distance & Ordering (`tracking.ingest.test.ts`)
1. **Valid In-Order Ping:** Returns `200`, writes `telemetry_points` with PostGIS `Point`, sets Redis `tp:bus:live:{busId}`, sets 20s TTL, increments H3 hex count.
2. **Invalid / Missing Device Credentials:** Returns `401` / `403` for bad key, revoked device, or unbound device (`409`).
3. **Malformed Payload:** Rejects `latitude: 95`, negative speed, future timestamp (`+10m`), or unknown fields (`400`).
4. **Duplicate Suppression:** Sending identical `(deviceId, seq)` twice returns `duplicate_ignored` on second call; DB `telemetry_points` count increases by `1`, H3 counter unchanged.
5. **Out-of-Order Safety:** Send `T=10:00:10` then `T=10:00:05`:
   - `T=10:00:05` returns `202 out_of_order_archived`.
   - `telemetry_points` stores both rows (second marked `is_out_of_order = true`).
   - Redis `tp:bus:live:{busId}` retains `T=10:00:10` coordinates & H3 cell (no regression!).
6. **Teleportation Distance Exclusion:** Unrealistic spatial jumps (`> 2000m`, `> 120s`, or implied velocity `> 130 km/h`) are flagged in `raw_meta.distanceExcluded = true` and excluded from `trips.distance_meters` while preserving raw telemetry.
7. **Dedup Failure Rollback, Payload Cap & Retention (`tracking.ingest.test.ts`):** Simulates a transient PostgreSQL failure after acquiring `tp:ingest:dedup:{deviceId}:{seq}` to prove the dedup key is deleted so retry succeeds; enforces `413 PAYLOAD_TOO_LARGE` (`>100kb`) and verifies `TelemetryRetentionJob` purges `telemetry_points` older than `TELEMETRY_RETENTION_DAYS`.
8. **Ingest Spoof Protection (`tracking.ingest.test.ts`):** Verifies fake requests spoofing `X-Device-Id` hit `ingestLimiter` (`req.ip`) before device auth without exhausting a genuine device's `ingestDeviceLimiter` (`req.device.deviceId`).

### 3.5 Simulator Boundary & Cross-Endpoint Consistency (`simulator.and.consistency.test.ts`)
1. **Route Boundary Reversal:** Verifies `advanceBusAlongRoute` reverses cleanly at terminal endpoints without velocity spikes or coordinate teleportation.
2. **Cross-Endpoint Online Count Parity:** Verifies `/tracking/live`, `/tracking/overview`, `/buses`, `/routes`, and `/heatmap/live` report identical online vehicle counts through offline transitions and recovery.

### 3.2 H3 Atomic Heatmap & Offline Reconciliation (`heatmap.lua.test.ts`)
1. **Cell Transition:** Moving bus from Cell A to Cell B decrements Cell A (`HDEL` when 0) and increments Cell B in a single Lua call.
2. **Concurrent Updates:** 20 parallel position updates across multiple buses result in `SUM(tp:h3:res8:counts) === SCARD(tp:buses:online)`.
3. **Offline Expiration & Race Protection:**
   - Simulate TTL expiry → sweeper marks bus `OFFLINE` and decrements its H3 cell cleanly.
   - If TTL key is refreshed immediately before `mark_bus_offline.lua` runs, Lua aborts offline transition (`still_online`) and preserves count.
4. **Reconciler Self-Healing:** Inject artificial drift into Redis `tp:h3:res8:counts`, run `reconcileHeatmap()`, verify counts exactly match active online buses.

### 3.3 PostGIS Spatial Alerts (`alerts.spatial.test.ts`)
1. **Route Deviation Inside Corridor:** Point 40 m from `TP-101` `LineString` → zero deviation alert.
2. **Route Deviation Outside Corridor:** Point 280 m from `TP-101` `LineString` → creates `ROUTE_DEVIATION` (`WARNING`) alert with accurate `measured_value` (~280 m).
3. **Overspeed + Cooldown:** Two consecutive `80 km/h` pings within 10s create **one** `OVERSPEED` alert (second suppressed by 60s Redis cooldown).
4. **Alert Workflow:** `OPERATOR` acknowledges & resolves alert; `AUDIT_LOGS` records both mutations.

### 3.4 Security & RBAC (`security.rbac.test.ts`)
1. **Unauthenticated Access:** Protected endpoints return `401`.
2. **Role Matrix Enforcement:**
   - `VIEWER` receives `403` on `POST /buses`, `PATCH /alerts/:id/acknowledge`, `POST /devices`, `GET /audit-logs`.
   - `OPERATOR` receives `200` on `PATCH /alerts/:id/acknowledge`, `403` on `POST /devices` and `GET /audit-logs`.
   - `ADMIN` receives `200` on `/audit-logs` and device provisioning.
3. **Refresh Token Reuse Detection & Race Safety:** Reusing an already rotated refresh token or issuing two parallel refresh requests returns `401 TOKEN_REUSE_DETECTED` and revokes the entire token family (leaving `refreshToken` out of JSON responses).
4. **Rate Limiting, HS256 Pinning & Timing Defense:** Exceeding IP+email or IP-only login thresholds triggers `429 Too Many Requests`; `HS256` algorithm pinning rejects forged algorithms.

---

## 4. Test Environment Isolation Rules

To avoid polluting or damaging the existing `transitpulse` development database:
- Automated integration tests will either run against a dedicated `transitpulse_test` database created cleanly via SQL/Prisma or wrap/clean test-seeded records tagged by test prefix, **without ever resetting or dropping the user's existing Docker volumes**.
- Redis integration tests will use an isolated Redis key prefix (`tp_test:`) or dedicated Redis logical DB (`redis://127.0.0.1:6379/1`) so live dev state in DB `0` is untouched.
