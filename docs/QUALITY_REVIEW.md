# TransitPulse — Quality & Technical Review Report

> **Assessment Scope:** Post-MVP engineering quality pass covering geospatial correctness, real-time state consistency, simulator accuracy, alert incident lifecycle, security/audit integrity, and enterprise control-room UI/UX.

---

## 1. Issues Identified & Confirmed Root Causes

### 1.1 Inflated Trip Distances (~233–296 km on Short Routes)
- **Symptoms:** `BUS-TP-016` reported `296.8 km` (`maxSpeedKmh: 34`), `BUS-TP-009` `263.7 km`, and `BUS-TP-007` `240.6 km` over ~582 telemetry points.
- **Confirmed Root Causes (via PostgreSQL `telemetry_points` inspection):**
  1. **Unchecked Teleportation Threshold:** `TrackingService.ingest` allowed any step `d < 5000` meters regardless of elapsed time `dt` or implied speed (`5,000 m / 5 s = 3,600 km/h`).
  2. **Overlapping Simulator Streams & Restart Resets:** Live DB inspection on `BUS-TP-004` (`14:42:16Z`) showed two concurrent telemetry streams (`seq=1..` and `seq=449..`) alternating within ~0.2s (`15.5 km` apart). Each ping was monotonically newer than the other stream's previous ping, passing `isOutOfOrder = false` and accumulating multi-kilometer zigzags whenever streams came within `5 km`. Additionally, restarting the simulator reset `seq = 1` and `progress` to initial route slots without state persistence.
  3. **Misleading Trip Replay Polylines:** `TripsPage` connected all telemetry points in a single `L.polyline`, drawing straight lines across invalid gaps.

### 1.2 Inconsistent Online Vehicle Counts Across Views
- **Confirmed Root Causes:**
  1. `FleetPage` fetched `GET /api/v1/buses` independently once on mount (reading PostgreSQL `connectivity_status`, never updating via Socket.IO), while `RoutesPage` read `online_bus_count` from PostgreSQL and `OverviewPage` polled `GET /api/v1/tracking/overview` every 10s.
  2. `TransitContext.refreshAllSnapshots()` had no in-flight sequence guard (`snapshotSeqRef`) or timestamp comparison, allowing a slower REST snapshot to overwrite newer Socket.IO deltas.

### 1.3 Simulator 25-Second Signal-Drop Logging
- **Confirmed Root Cause:** In `apps/simulator/src/runner.ts`, `BUS-TP-019` correctly skipped HTTP dispatch during `offlineTicksRemaining > 0`, returning `'BUS-TP-019:offline_sim'`. However, the tick summary counted `results.filter(r => r.status === 'fulfilled').length` and logged `Dispatched 20/20`, conflating skipped offline frames, duplicates, and HTTP failures with successful dispatches.

### 1.4 H3 Heatmap Visibility & Interactivity
- **Confirmed Root Causes:**
  1. `h3-js` v4 `cellToBoundary` coordinates (`[lat, lng]`) were valid, but polygons used low fill opacity (`0.22`) and thin borders (`1.2px`) on dark inverted OpenStreetMap tiles beneath thicker route polylines (`3.5px`) and markers.
  2. No dedicated Leaflet `heatmapPane` z-ordering, no density legend, no centered bus count labels, and no click popup inspecting vehicles inside a cell.

### 1.5 Alert Flooding Without Incident Grouping or Recovery
- **Confirmed Root Cause:** `AlertEngineService` inserted a brand-new `OPEN` row in `alerts` every time the 60s Redis cooldown expired (`28` duplicate `OVERSPEED` rows in ~30 min), with no `occurrence_count`, `first_seen_at`/`last_seen_at` tracking, or auto-recovery when the vehicle returned within thresholds.

### 1.6 Misleading Failed Login Audit Attribution & Security Gaps
- **Confirmed Root Causes:**
  1. `AuthService.login` set `actorUserId: user?.id ?? null` and `actorRole: user?.role ?? 'ANONYMOUS'` on `AUTH_LOGIN_FAILED`. A failed login targeting `admin@transitpulse.local` was falsely attributed in `audit_logs` as performed by the `ADMIN` user.
  2. `POST /api/v1/auth/refresh` lacked a dedicated rate limiter, and `authenticateUser` did not check Redis for immediate deactivation/role changes mid-JWT TTL.

---

## 2. Changes Implemented

### Backend (`apps/api` & `packages/shared`)
- **Velocity- & Gap-Guarded Trip Distance ([tracking.service.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/tracking/tracking.service.ts)):** Added `evaluateValidatedSegmentDistance()` rejecting segments with `dtSeconds <= 0`, `dtSeconds > 120`, `distance > 2000 m`, or `impliedKmh > 130` from `trips.distance_meters` while preserving all raw `telemetry_points` and flagging `raw_meta.distanceExcluded = true`. Added `GET /api/v1/tracking/analytics` querying genuine 5-minute PostgreSQL speed/alert buckets.
- **Non-Destructive Migration & Existing Data Repair ([migration.sql](file:///c:/Projects/TransitPulse/apps/api/prisma/migrations/202612150002_incident_lifecycle/migration.sql)):** Added `occurrence_count`, `first_seen_at`, `last_seen_at`, and `auto_resolved` to `alerts`. Recomputed `trips.distance_meters` from stored `telemetry_points` excluding teleportation jumps (e.g., `BUS-TP-016` corrected from `296.83 km` to `23.04 km` with all 682 telemetry points preserved).
- **Alert Incident Lifecycle ([alert-engine.service.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/alerts/alert-engine.service.ts), [alerts.router.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/alerts/alerts.router.ts)):** Grouped repeated violations into active `(busId, type)` incidents (`occurrence_count++`, `last_seen_at`, peak `measured_value`, severity escalation, throttled `alert:updated`), implemented 2-ping hysteresis auto-recovery (`auto_resolved = true`), and added date filters + status/severity summary counts to `GET /api/v1/alerts`.
- **Cross-Endpoint Connectivity Parity ([fleet.router.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/fleet/fleet.router.ts), [routes.router.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/routes/routes.router.ts)):** Synced `GET /api/v1/buses` and `GET /api/v1/routes` against Redis `tp:buses:online`.
- **Security & Audit Fixes ([auth.service.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/auth/auth.service.ts), [auth.ts](file:///c:/Projects/TransitPulse/apps/api/src/common/middleware/auth.ts), [rate-limit.ts](file:///c:/Projects/TransitPulse/apps/api/src/common/middleware/rate-limit.ts), [audit.service.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/audit/audit.service.ts), [users.router.ts](file:///c:/Projects/TransitPulse/apps/api/src/modules/users/users.router.ts)):** Attributed `AUTH_LOGIN_FAILED` to `actorUserId: null` / `actorRole: 'ANONYMOUS'`, expanded `SENSITIVE_KEYS`, wired `authRefreshLimiter` on `/auth/refresh`, and added Redis `tp:user:status:{userId}` enforcement invalidated on `PATCH /users/:id`.

### Simulator ([runner.ts](file:///c:/Projects/TransitPulse/apps/simulator/src/runner.ts))
- Added single-instance PID lock (`.simulator.lock`), restart state persistence (`.simulator-state.json`, gitignored), physically accurate segment-boundary `advanceBusAlongRoute()`, and accurate per-tick outcome breakdown (`attempted`, `succeeded`, `skippedOffline`, `duplicate`, `outOfOrder`, `failed`).

### Enterprise UI/UX (`apps/web/src`)
- **Unified Live Store & Shell ([TransitContext.tsx](file:///c:/Projects/TransitPulse/apps/web/src/context/TransitContext.tsx), [App.tsx](file:///c:/Projects/TransitPulse/apps/web/src/App.tsx)):** Added `snapshotSeqRef` stale-REST protection + timestamp merge, unified live `overview` & `routes` derivation, expandable sidebar, last-synced timestamp, and disconnected/error status banner.
- **Overview ([OverviewPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/OverviewPage.tsx)):** Added 6-metric KPI hierarchy, fleet health distribution bar, real stored-telemetry 5-minute speed/incident trend chart, corridor matrix, enlarged `h-96` spatial preview, and incident triage feed.
- **Live Map & H3 ([LiveMapCanvas.tsx](file:///c:/Projects/TransitPulse/apps/web/src/components/LiveMapCanvas.tsx), [LiveTrackingPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/LiveTrackingPage.tsx)):** Added dedicated `heatmapPane` (`zIndex: 350`), high-contrast hex styling, centered cell count badges, clickable hex popups listing active buses, density & marker legend, `Fit Fleet`, `Follow`, fullscreen toggle, and distinct `ONLINE` / `SPD` / `DEV` / `OFF` marker states.
- **Operations Consoles ([FleetPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/FleetPage.tsx), [DevicesPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/DevicesPage.tsx), [RoutesPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/RoutesPage.tsx), [TripsPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/TripsPage.tsx), [AlertsPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/AlertsPage.tsx), [AuditLogsPage.tsx](file:///c:/Projects/TransitPulse/apps/web/src/pages/AuditLogsPage.tsx), [ConfirmDialog.tsx](file:///c:/Projects/TransitPulse/apps/web/src/components/ConfirmDialog.tsx)):** Added summary cards, sorting/pagination, detail drawers, confirmation dialogs for retire/suspend/rotate-key, numbered stops + START/END + deviation corridor buffer, gap-omitted trip replay with `1x/2x/4x/8x` speeds, incident grouping columns, and audit metadata drawer.

---

## 3. Verification Executed & Results

| Check | Scope | Result |
| :--- | :--- | :--- |
| `npm run build` | `@transitpulse/shared`, `@transitpulse/api`, `@transitpulse/web` (Vite), `@transitpulse/simulator` | **Passed** (0 TS/Vite errors) |
| `npm test` (Vitest + Supertest) | 6 test files, 12 tests against `transitpulse_test` + Redis DB `1` ([tracking.ingest.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/tracking.ingest.test.ts), [heatmap.lua.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/heatmap.lua.test.ts), [alerts.spatial.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/alerts.spatial.test.ts), [security.rbac.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/security.rbac.test.ts), [realtime.ws.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/realtime.ws.test.ts), [simulator.and.consistency.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/simulator.and.consistency.test.ts)) | **Passed (12/12)** |
| Live API Verification (`127.0.0.1:4000`) | Queried `/tracking/overview`, `/tracking/live`, `/buses`, `/routes`, `/heatmap/live`, `/tracking/analytics`, `/alerts`, `/trips` | **Passed** (`20/20` online parity across all 5 endpoints; `16` H3 cells; `10` real analytics buckets; `35` auto-resolved alerts; `BUS-TP-016` trip distance `23.04 km`) |
| Browser DevTools QA (`http://localhost:5173`) | Attempted via `browser` subagent | **Not Executed** — Chrome remote debugging (`DevToolsActivePort`) was not active on host |

---

## 4. Remaining Limitations & Manual Verification Checklist

### Remaining Limitations
1. **Browser Automation Unavailable in Session:** Live DOM, console, and Leaflet visual inspection could not be executed via Chrome DevTools because Chrome remote debugging (`DevToolsActivePort`) was unavailable.
2. **Running Simulator Process:** Any `dev:sim` instance launched prior to this update (`tsx src/runner.ts --faults`, without file-watch) continues running the previous script until restarted.
3. **Prisma Engine DLL Lock on Windows:** While `dev:api` holds `query_engine-windows.dll.node` open, `prisma generate` cannot overwrite the DLL binary; restarting `dev:api` releases the lock if `prisma generate` needs to be re-run later.

### Manual Browser Verification Checklist
- [ ] Restart `npm run dev:sim -- --faults` and verify tick logs show `attempted`, `succeeded`, `skippedOffline`, `duplicate`, `outOfOrder`, `failed` accurately during `BUS-TP-019` 25s signal drop.
- [ ] Open `http://localhost:5173`, sign in as Admin, and verify zero console errors or failed network requests in DevTools.
- [ ] On **Live Tracking**, verify H3 hexagons show centered bus counts, clicking a hexagon opens its vehicle list popup, and `Fit Fleet` / `Follow` / `Stops` behave smoothly.
- [ ] Verify header, **Overview**, **Fleet**, and **Routes & Stops** show matching online vehicle counts (`20/20`, dropping to `19/20` during `BUS-TP-019` blackout).
- [ ] On **Trip History**, verify planned vs. actual trajectory renders cleanly without cross-city straight-line jumps and `1x–8x` replay works.
- [ ] On **Audit Logs**, trigger one wrong-password login attempt and confirm `AUTH_LOGIN_FAILED` lists `anonymous` / `ANONYMOUS` rather than `ADMIN`.
