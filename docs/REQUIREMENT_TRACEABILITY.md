# TransitPulse — Requirement Traceability Matrix (RTM)

**Assessment:** Katch Mobility — Senior Developer Technical Assessment (2-Day Delivery)  
**Audit Date:** 2026-12-15  

---

## 1. Interviewer Core Requirements Traceability

| Req ID | Interviewer Requirement | Architecture & Implementation Files | Automated Tests | Live Demo Screen / Endpoint | Status |
| :--- | :--- | :--- | :--- | :--- | :---: |
| `INT-01` | GPS bus tracking portal for any city (Ahmedabad synthetic corridors) | `packages/shared/src/ahmedabad-routes.ts`, `apps/api/prisma/seed.ts`, `apps/api/src/modules/routes/routes.router.ts` | `alerts.spatial.test.ts`, `simulator.and.consistency.test.ts` | Live Tracking Map (`/live`), Routes & Stops (`/routes`), `GET /api/v1/routes` | **Verified** |
| `INT-02` | Frontend and backend implementation | Backend: `apps/api/src/*`; Frontend: `apps/web/src/*`; Shared: `packages/shared/src/*` | Backend: 6 Vitest suites (`12/12` passing); Frontend: Vite `tsc -b && vite build` | Web Console (`http://localhost:5173`), API (`http://127.0.0.1:4000`) | **Verified** (Frontend lacks unit tests; live browser QA pending) |
| `INT-03` | Proper database structure (PostgreSQL + PostGIS) | `apps/api/prisma/schema.prisma`, `migrations/202612150001_init/migration.sql`, `migrations/202612150002_incident_lifecycle/migration.sql` | Verified via `transitpulse_test` migrations & all 6 integration suites | `GET /api/v1/health/ready` (`PostGIS 3.5`), Trips, Alerts, Audit | **Verified** |
| `INT-04` | Secure API architecture (JWT, RBAC, Device Auth, Rate Limits, Zod, Audit) | `apps/api/src/app.ts`, `common/middleware/auth.ts`, `rate-limit.ts`, `validate.ts`, `auth.service.ts`, `audit.service.ts`, `devices.router.ts` | `security.rbac.test.ts` (3 tests), `tracking.ingest.test.ts` (auth/Zod tests), `realtime.ws.test.ts` | Login screen, GPS Devices key modal, Audit Logs (`/audit`), Swagger `/api/docs` | **Verified** (See `CONF-02`, `CONF-03`, `CONF-11`) |
| `INT-05` | No actual GPS hardware connection required (Simulated 20 buses / 5s) | `apps/simulator/src/runner.ts`, `apps/api/prisma/seed.ts` (`.simulator-keys.json`) | `simulator.and.consistency.test.ts` (boundary reversal & consistency) | `npm run dev:sim -- --faults`, Live Tracking Map (`20` buses moving every 5s) | **Verified** |
| `INT-06` | Node.js/Express technology, NO Laravel | `package.json`, `apps/api/package.json` (Express 4, Node 22, TS, Prisma, Socket.IO) | `npm run build`, `npm test` | Express server on `:4000` | **Verified** |
| `INT-07` | Local or free database hosting | `docker-compose.yml` (`postgis/postgis:17-3.5`, `redis:7.4-alpine` on localhost) | Integration suites run against local `transitpulse_test` + Redis DB 1 | Local Docker Desktop containers | **Verified** |
| `INT-08` | High-quality code and design (Modular Monolith, SOLID, Enterprise UI) | `apps/api/src/modules/*`, `apps/api/src/infrastructure/*`, `apps/web/src/components/*`, `apps/web/src/pages/*` | Build & test suites; audited in `FINAL_TECHNICAL_AUDIT.md` | Dark control-room shell (`Overview`, `Live Tracking`, `Fleet`, `Devices`, `Routes`, `Trips`, `Alerts`, `Audit`) | **Verified** (See `CONF-06`..`CONF-13`) |
| `INT-09` | Planning and technical documentation | `docs/PRD.md`, `FUNCTIONAL_REQUIREMENTS.md`, `NON_FUNCTIONAL_REQUIREMENTS.md`, `ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `API_DESIGN.md`, `SECURITY.md`, `GPS_TRACKING_ENGINE.md`, `HEATMAP_DESIGN.md`, `UI_UX_DESIGN.md`, `TESTING_STRATEGY.md`, `DEVELOPMENT_ROADMAP.md`, `ACCEPTANCE_CRITERIA.md`, `QUALITY_REVIEW.md`, `FINAL_TECHNICAL_AUDIT.md` | N/A (Documentation) | `README.md`, `docs/*`, `/api/docs` Swagger UI | **Verified** (Minor doc sync items in `CONF-14`) |
| `INT-10` | Working live demonstration | `npm run dev:api`, `npm run dev:sim -- --faults`, `npm run dev:web` | Live HTTP checks on `:4000` verified `20/20` online, `16` H3 cells, `10` analytics buckets | End-to-end console walkthrough (`http://localhost:5173`) | **Verified (API/Sim)** / **Manual Browser Check Pending** |
| `INT-11` | Independent architectural thinking (Atomic H3 Lua, Out-of-Order, Incident Grouping, Velocity Guard) | `infrastructure/lua/*.lua`, `heatmap.service.ts`, `tracking.service.ts`, `alert-engine.service.ts`, `offline-sweeper.ts` | `heatmap.lua.test.ts`, `tracking.ingest.test.ts`, `alerts.spatial.test.ts`, `simulator.and.consistency.test.ts` | H3 Heatmap Layer, Alert Incident Grouping & Auto-Recovery, Gap-Omitted Trip Replay | **Verified** |

---

## 2. Functional Feature Traceability

| Feature | Primary Files | Verification Evidence |
| :--- | :--- | :--- |
| **Overview Dashboard** | `apps/web/src/pages/OverviewPage.tsx`, `apps/api/src/modules/tracking/tracking.service.ts` (`getOverviewSummary`, `getAnalyticsSeries`) | Live `/tracking/overview` & `/tracking/analytics` (`10` buckets); `simulator.and.consistency.test.ts` |
| **Live GPS Tracking & Telemetry Drawer** | `apps/web/src/pages/LiveTrackingPage.tsx`, `LiveMapCanvas.tsx`, `BusTelemetryDrawer.tsx`, `apps/api/src/infrastructure/realtime.ts` | `realtime.ws.test.ts`, live `/tracking/live` |
| **H3 Bus Density Heatmap** | `apps/api/src/modules/heatmap/heatmap.service.ts`, `heatmap.router.ts`, `lua/update_bus_live_and_h3.lua`, `lua/mark_bus_offline.lua`, `LiveMapCanvas.tsx` | `heatmap.lua.test.ts` (`SUM(h3) === SCARD(online)` + drift repair) |
| **Duplicate & Out-of-Order Handling** | `apps/api/src/modules/tracking/tracking.service.ts:144-296`, `schema.prisma` (`uq_telemetry_device_recorded`) | `tracking.ingest.test.ts` (tests 3 & 4) |
| **Online / Offline Detection** | `apps/api/src/modules/tracking/offline-sweeper.ts`, `lua/mark_bus_offline.lua` | `heatmap.lua.test.ts`, `simulator.and.consistency.test.ts` |
| **Overspeed & PostGIS Route Deviation Alerts** | `apps/api/src/modules/alerts/alert-engine.service.ts`, `alerts.router.ts`, `apps/web/src/pages/AlertsPage.tsx` | `alerts.spatial.test.ts` (incident grouping + 2-ping auto-recovery + ack/resolve) |
| **Fleet & GPS Device Management** | `apps/api/src/modules/fleet/fleet.router.ts`, `devices/devices.router.ts`, `apps/web/src/pages/FleetPage.tsx`, `DevicesPage.tsx` | `security.rbac.test.ts` (RBAC + key rotation invalidation) |
| **Routes & Stops** | `apps/api/src/modules/routes/routes.router.ts`, `apps/web/src/pages/RoutesPage.tsx` | `simulator.and.consistency.test.ts` (`onlineBusCount` parity) |
| **Trip History & Playback** | `apps/api/src/modules/trips/trips.router.ts`, `tracking.service.ts` (`evaluateValidatedSegmentDistance`), `apps/web/src/pages/TripsPage.tsx` | `tracking.ingest.test.ts` (teleportation jump excluded); live `/trips` check (`23.04 km`) |
| **Audit Logging & RBAC** | `apps/api/src/modules/audit/audit.service.ts`, `audit.router.ts`, `apps/web/src/pages/AuditLogsPage.tsx` | `security.rbac.test.ts` (RBAC matrix + `AUTH_LOGIN_FAILED` anonymous attribution) |
| **API Documentation (OpenAPI)** | `apps/api/src/config/swagger.ts`, `apps/api/src/app.ts:108-111` | Verified `/api/docs.json` endpoint live on `:4000` |
