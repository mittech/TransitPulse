# TransitPulse — QA Verification Report

**Branch:** `review-fixes`  
**Environment Verified:** Windows 11 · Node.js `v22.23.5` · Docker PostgreSQL 17 (`postgis/postgis:17-3.5`) · Redis 7.4 · Fault-injecting GPS Simulator (`--faults`)

---

## 1. Automated Verification Summary

### 1.1 Static Analysis, Formatting & Workspace Build
| Check | Command | Result | Notes |
|---|---|---|---|
| **ESLint** | `npm run lint` | **Passed** | 0 errors, 0 warnings across workspaces and E2E |
| **Prettier** | `npm run format:check` | **Passed** | Clean formatting across `apps/**`, `packages/**`, `tests/e2e/**` |
| **Shared, API, Web, Simulator Builds** | `npm run build` | **Passed** | Web entry JS reduced from `539.00 kB` to `81.07 kB` (gzip `21.81 kB`); zero Vite chunk-size warnings |

### 1.2 Vitest Unit & Integration Suite (`npm test`)
Executed against isolated `transitpulse_test` (PostgreSQL/PostGIS) & Redis DB `1` (`tests/helpers/test-db-guard.ts`):
- **Test Files:** **10 passed / 10 total (0 failed)**
- **Test Cases:** **40 passed / 40 total (0 skipped, 0 failed)**

| Test Suite | Tests | Verified Scope |
|---|---|---|
| `tests/distance.unit.test.ts` | 6 | Haversine & velocity-guarded segment distance (normal, teleport jump, >120s gap, non-positive dt, first point) |
| `tests/test-db-safety.unit.test.ts` | 4 | Refuses non-`_test` DB, missing `TEST_DATABASE_URL`, Redis DB `0`, DB identity check |
| `tests/xss.safety.test.ts` | 1 | Blocks `<script>` / `<img onerror>` inputs on API create/update |
| `tests/tracking.ingest.test.ts` | 8 | GPS ingest validation, dedup release on transient DB error, Lua monotonic out-of-order guard, retention purge, split IP/device rate limit |
| `tests/outbox.recovery.test.ts` | 3 | PG CTE commit on Redis Lua failure -> HTTP 202 `persisted_pending_recovery`, retry recovery without false `duplicate_ignored`, background crash `PROCESSING` recovery without double counting, `FAILED` after `OUTBOX_MAX_ATTEMPTS` |
| `tests/heatmap.lua.test.ts` | 2 | Atomic H3 move + offline sweeper, concurrent ingest burst + simultaneous `reconcile()` + stale ping protection (`SUM(h3) === SCARD(online)`) |
| `tests/alerts.spatial.test.ts` | 4 | Incident grouping, 2-ping hysteresis auto-resolve, active marker TTL renewal & DB rehydration after Redis flush, PostGIS `ST_Distance` deviation |
| `tests/realtime.ws.test.ts` | 4 | Socket.IO auth handshake, room UUID & ADMIN RBAC, live JWT `exp` disconnect & `auth:refresh`, logout `jti` & deactivation disconnect |
| `tests/security.rbac.test.ts` | 5 | RBAC matrix, parallel refresh atomicity, key rotation revocation, HS256 pinning, trust proxy + login IP limiter |
| `tests/simulator.and.consistency.test.ts` | 3 | Terminal reversal boundary, cross-endpoint online count parity, bus retirement cleanup, `GET /buses/:id` Redis sync, `PATCH /routes/:id` cache invalidation, `POST /trips` active-trip 409 guard, `--faults` flag parsing + backoff retry |

### 1.3 Cross-Browser Playwright E2E + `@axe-core/playwright` (`npm run test:e2e`)
Executed against live API (`http://127.0.0.1:4000`), live Vite Web (`http://localhost:5173`), and running GPS Simulator (`npm run dev:sim -- --faults`):
- **Projects Covered:** `setup`, `chromium`, `firefox`, `webkit`, `mobile-chrome` (Pixel 7), `tablet` (768×1024)
- **Total Scenarios:** **124**
- **Passed:** **120**
- **Skipped:** **4** (negative failed-login rate-limit flood in `auth.spec.ts` intentionally skipped on non-Chromium browsers so isolated Chromium + `rate-limit.api.spec.ts` verifies lockout cleanly)
- **Failed:** **0**

---

## 2. Live Simulator Fault-Injection Verification

Command tested from repository root:
```powershell
npm run dev:sim -- --faults
```
Verified output from running daemon:
- Startup logged: `tsx apps/simulator/src/runner.ts --faults` -> `[TransitPulse Simulator] Starting 20 simulated buses across 5 Ahmedabad routes -> http://127.0.0.1:4000 (interval=5000ms, faults=true, resumed=false)`.
- Observed live fault cycles in simulator & API logs:
  - Normal traversal + terminal turnaround (`20/20` online on baseline ticks)
  - `BUS-TP-019` 25s signal blackout (>20s TTL -> `OfflineSweeper` batched DB offline update + H3 decrement -> automatic recovery on tick 6)
  - `BUS-TP-003` overspeed incident (`82 km/h`) & `BUS-TP-007` corridor deviation (~290m off-route) -> incident grouping & 2-ping auto-recovery
  - `BUS-TP-011` duplicate & out-of-order replay -> `duplicate_ignored` + `202 out_of_order_archived`
  - `BUS-TP-015` invalid coordinate probe (`lat=199.9`) -> `validation_rejected (400)` without advancing sequence counter

---

## 3. Headless Chromium Visual Verification & Screenshots

Captured against live UI (`http://localhost:5173`) and inspected directly via image review:
- [`docs/screenshots/01-login.png`](screenshots/01-login.png) — Operator Sign-In form, demo role quick-fill buttons, simulation disclaimer banner.
- [`docs/screenshots/02-overview.png`](screenshots/02-overview.png) — `WS: CONNECTED`, `20/30 ONLINE`, KPI hierarchy (`30` total fleet, `20` online, `10` offline, `34.5 km/h` avg speed, `18` active H3 cells), real 5-minute PostgreSQL telemetry trend bars, 5-corridor health matrix, incident feed, and Live Spatial Preview.
- [`docs/screenshots/03-live-tracking-heatmap.png`](screenshots/03-live-tracking-heatmap.png) — Dark-mode Leaflet map with directional bus markers (`BUS-TP-001` selected drawer showing real speed, heading, H3 cell, seq, trip distance), H3 Resolution-8 density cells & legend, and live Fleet Strip.
- [`docs/screenshots/04-alerts.png`](screenshots/04-alerts.png) — Spatial Incidents summary bar, filters, grouped occurrence count badges, Ack/Resolve action controls.
- [`docs/screenshots/05-trips-replay.png`](screenshots/05-trips-replay.png) — Trip History list, planned corridor vs actual telemetry path, gap exclusion badge (`2 invalid gaps omitted`), and Play/Pause/speed (`1x–8x`)/seek controls.

All post-login page transitions reported `failedRequests: []` and clean logout return to `http://localhost:5173/`.
