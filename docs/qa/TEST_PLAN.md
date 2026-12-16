# TransitPulse — Master QA Test Plan

## 1. Document Purpose
This Test Plan defines the end-to-end quality assurance strategy, test scope, environments, test types, entry/exit criteria, and risks for **TransitPulse — Real-Time Transit Intelligence Platform**.

All test execution verifies the running local stack:
- **Web Console:** React 18 + TypeScript + Vite + Tailwind CSS + Leaflet (`http://localhost:5173`)
- **Backend API:** Node.js 22 + Express + TypeScript (`http://localhost:4000`, Swagger UI at `http://localhost:4000/api/docs`)
- **Realtime:** Socket.IO `/realtime` namespace
- **Data Stores:** PostgreSQL 17 + PostGIS 3.5.2, Redis 7.4 + atomic Lua scripts, Uber `h3-js`
- **Telemetry Source:** 20-bus synthetic Ahmedabad GPS simulator (`npm run dev:sim -- --faults`)

---

## 2. Scope

### In Scope
1. **Authentication & Session Management:** Login, logout, `httpOnly` cookie refresh rotation, token reuse family detection, rate limiting, session persistence across page reload.
2. **Role-Based Access Control (RBAC):** `ADMIN`, `OPERATOR`, and `VIEWER` UI visibility, interactive permissions, and direct API enforcement across all modules.
3. **Overview Dashboard:** Fleet KPI parity (`Total`, `Online`, `Offline`, `Active Trips`, `Open Alerts`), fleet health distribution, 60-minute historical telemetry trend chart, corridor health matrix, live map preview, and alert triage feed.
4. **Live Tracking & H3 Heatmap:** Leaflet map initialization, 20 moving markers, route/status/search filters, bus telemetry drawer, H3 Resolution-8 hexagon rendering + clickable density popups, Dark/OSM map mode toggle, auto-follow, fit-to-fleet, fullscreen, offline detection (`20s` TTL) & recovery.
5. **Fleet & GPS Device Management:** Search, filter, pagination, bus creation/editing, duplicate constraint handling, retirement confirmation workflow, device registration, one-time API key reveal, key rotation, suspension/revocation, bus binding/unbinding, and immediate auth cache invalidation on ingest.
6. **Routes & Stops:** Corridor map rendering, numbered stops, origin/terminal markers, deviation corridor buffer toggle, route creation/validation, speed (`10–140 km/h`) and deviation (`20–2000 m`) rule updates.
7. **Trip History & Playback:** Trip filtering, detail inspection, play/pause/speed (`1x–10x`)/seek scrubbing, excluded telemetry gap badges, velocity-guarded trip distance accuracy.
8. **Alert Engine & Incident Lifecycle:** Real-time `OVERSPEED` and `ROUTE_DEVIATION` generation, incident grouping (`occurrenceCount`), acknowledge/resolve workflows, 2-ping hysteresis auto-recovery, and filtering.
9. **Audit Logging:** Immutable audit trail for authentication success/failure (`ANONYMOUS` on failed login), mutations, secret redaction, filtering, and pagination (`ADMIN` only).
10. **GPS Telemetry Ingestion API:** Device header authentication (`X-Device-Id`, `X-Device-Key`), schema boundary checks, deduplication (`(deviceId, seq)`), out-of-order archival, future/retention window validation, payload size limit (`100kb`), and rate limiting.
11. **Realtime WebSocket Layer:** Authenticated `/realtime` connection, live telemetry/heatmap/alert push updates, reconnect resynchronization, and teardown on logout.
12. **UI/UX, Accessibility & Responsiveness:** Keyboard navigation, form labels (`aria` / `<label>`), color contrast, confirmation dialogs, error/empty/loading states, browser history navigation, and desktop/laptop/tablet/mobile layouts.

### Out of Scope
- Real physical GPS hardware integrations (synthetic simulator only).
- Multi-instance horizontal scaling / `@socket.io/redis-adapter` clustering (single API instance in MVP).
- Production cloud deployment, TLS termination, or CDN load testing beyond local baseline checks.
- Modifying application source code during QA execution (bugs are logged strictly in `docs/qa/BUG_REPORT.md`).

---

## 3. Test Types & Strategy

| Test Type | Manual Approach | Automated Approach (Playwright) |
| :--- | :--- | :--- |
| **Functional** | Execute P1/P2 workflows across all 8 UI pages + Swagger/REST endpoints | Page Object Model specs per module (`tests/e2e/*.spec.ts`) |
| **RBAC & Security** | Switch between Admin, Operator, Viewer in UI + direct REST calls with Viewer JWT | `rbac.spec.ts` UI matrix + `tests/e2e/api/rbac.api.spec.ts` across every write endpoint; verify `httpOnly` cookies, rate limits, secret redaction |
| **Realtime & Spatial** | Observe 5s simulator ticks, `--faults` overspeed/deviation/blackout events, H3 hex counts | `tests/e2e/realtime.spec.ts` injecting deterministic GPS pings via API and polling UI state without fixed sleeps |
| **Negative & Boundary** | Invalid credentials, out-of-range coordinates/speeds, >100kb payload, >30d/future timestamps | `tests/e2e/api/ingest.api.spec.ts`, `auth.spec.ts`, route/fleet validation specs |
| **UI/UX & Accessibility** | Keyboard tab navigation, form label inspection, browser back/forward, page reload | `a11y.spec.ts` using `@axe-core/playwright` across all main views + visual smoke screenshots |
| **Responsive & Cross-Browser** | Chrome desktop/tablet/mobile inspection | Playwright projects: `chromium`, `firefox`, `webkit`, `Mobile Chrome` (Pixel 7), `tablet` (`768x1024`) |
| **Basic Performance** | Observe UI responsiveness with 20 live buses + 5s ticks; verify API health/snapshot latency | Response time assertions (<1s for snapshot/health APIs) and non-blocking UI interaction checks |

---

## 4. Test Environments & Test Data

- **Local Development / QA Stack:**
  - PostgreSQL 17 + PostGIS 3.5.2 (`127.0.0.1:5432/transitpulse`)
  - Redis 7.4 (`127.0.0.1:6379/0`)
  - API (`http://localhost:4000`), Web (`http://localhost:5173`), Simulator (`--faults`)
- **Seeded Demo Accounts:**
  - **Admin:** `admin@transitpulse.local` / `Admin@Transit2026!`
  - **Operator:** `operator@transitpulse.local` / `Operator@Transit2026!`
  - **Viewer:** `viewer@transitpulse.local` / `Viewer@Transit2026!`
- **E2E Isolation Principle:** Automated specs create uniquely named records (prefixed with `E2E-...-<timestamp>`) and clean up created resources or use isolated tests so seeded fleet/corridor stability is preserved.

---

## 5. Entry & Exit Criteria

### Entry Criteria
- Docker Postgres (PostGIS) and Redis containers are healthy.
- Prisma migrations are applied and demo seed data exists.
- `GET /api/v1/health/ready` returns `200` (`status: "ready"`).
- Vite web app serves `http://localhost:5173` (`200`) and simulator streams frames.

### Exit Criteria
- 100% of `SMOKE_CHECKLIST.md` (15 P1 smoke checks) executed and documented.
- All P1 and planned P2 manual test cases executed with real PASS/FAIL/BLOCKED outcomes and evidence screenshots.
- Automated Playwright suite (`@smoke` + `@regression`) implemented and executed across browser/viewport projects with flakiness stabilized.
- All discovered defects recorded with reproduction steps, evidence, and severity in `docs/qa/BUG_REPORT.md`.
- Zero unverified PASS claims.

---

## 6. Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Rate limiters (`login`, `login-ip`, `ingest`) triggered during negative/security tests | Subsequent automated tests hit `429` | Use unique test emails/forwarded IPs or run rate-limit stress tests at the end / with isolated test inputs |
| Running simulator updates bus coordinates/alerts concurrently during E2E assertions | Non-deterministic UI assertions if reading random bus counts | Target freshly created E2E buses/devices or deterministic `expect.poll` assertions rather than static counts |
| Browser remote debugging (`DevToolsActivePort`) unavailable during headless runs | Manual browser steps blocked in Chrome MCP | Explicitly verify connectivity before Phase 2; report any `BLOCKED` manual steps honestly and verify via Playwright headless browsers in Phase 4–5 |
| Leaflet canvas & SVG map selectors lack explicit `data-testid` hooks | Fragile DOM CSS locators | Use ARIA roles/labels/text where possible and log missing testability attributes in `docs/qa/TESTABILITY_NOTES.md` |
