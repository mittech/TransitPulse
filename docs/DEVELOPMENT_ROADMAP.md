# TransitPulse — 2-Day Development Roadmap

> **Delivery Target:** Working, secure, verified **Tier 1 MVP within 48 hours (2 days)** on top of the existing PostgreSQL 17 + PostGIS 3.5.2 and Redis 7.4 infrastructure.

---

## 1. Execution Strategy

- **Day 1 Focus — Backend Core, Spatial Engines & Simulator:** Establish monorepo, Prisma + PostGIS schema, synthetic Ahmedabad seed data, Auth/RBAC, GPS ingestion pipeline, atomic H3 Lua counters, PostGIS alert rules, offline sweeper, and the 20-bus simulator so live streaming data exists by end of Day 1.
- **Day 2 Focus — Management APIs, Control-Room UI, Docs & Automated Verification:** Build remaining CRUD/query APIs, OpenAPI/Swagger UI, React + Leaflet + Socket.IO control-room console, and execute full Vitest + Supertest verification.

---

## 2. Day 1 — Backend Foundation & Real-Time Engines

| Block | Workstream | Deliverables | Priority |
| :--- | :--- | :--- | :--- |
| **D1-M1** | **Workspace & Infra Wiring** | npm workspaces (`apps/api`, `apps/web`, `apps/simulator`, `packages/shared`), strict TypeScript configs, `.env.example`, Zod env loader, `pino` logger, Express app + `/health/ready`. | `[MVP]` |
| **D1-M2** | **Database & Ahmedabad Seed** | Prisma schema + SQL migration (`postgis` extension, `GIST`/`BTREE` indexes), seed script for 3 demo users, 5 synthetic Ahmedabad routes (`TP-101`..`TP-105`), ~35 stops, 20 buses, 20 GPS devices. | `[MVP]` |
| **D1-M3** | **Auth, RBAC & Audit** | Login, refresh token rotation with reuse detection, logout, `/auth/me`, `requireRole` middleware, rate limiters, `audit_logs` writer. | `[MVP]` |
| **D1-A1** | **GPS Ingestion & H3 Lua** | Device key auth + Redis cache, Zod payload validation, dedup + out-of-order handling, `update_bus_live_and_h3.lua`, `mark_bus_offline.lua`, 5s offline sweeper, 60s H3 reconciler. | `[MVP]` |
| **D1-A2** | **Spatial Alerts & Socket.IO** | Overspeed rule, PostGIS `ST_Distance` route deviation rule, Redis cooldowns, Socket.IO `/realtime` JWT handshake + `bus:telemetry`, `bus:online`, `bus:offline`, `heatmap:update`, `alert:created`. | `[MVP]` |
| **D1-E1** | **GPS Simulator Runner** | 20 buses moving every 5s along the 5 Ahmedabad corridors with fault-injection flags (overspeed, deviation, duplicate, out-of-order, offline drop). | `[MVP]` |

**Day 1 Checkpoint:** Running `api` + `simulator` streams 20 simulated buses into PostgreSQL/PostGIS and Redis, triggers overspeed/deviation alerts, updates H3 counters atomically, and emits Socket.IO events.

---

## 3. Day 2 — Management APIs, Control-Room UI & Verification

| Block | Workstream | Deliverables | Priority |
| :--- | :--- | :--- | :--- |
| **D2-M1** | **Management & Query APIs** | Endpoints for `/tracking/*`, `/heatmap/live`, `/buses`, `/devices` (create/bind/rotate-key), `/routes`, `/trips` (+ breadcrumb telemetry), `/alerts` (ack/resolve), `/audit-logs`. | `[MVP]` |
| **D2-M2** | **OpenAPI / Swagger UI** | OpenAPI 3.1 spec + `/api/docs` interactive Swagger UI covering auth, device ingestion, and all REST routes. | `[MVP]` |
| **D2-A1** | **Control-Room Shell & Live Map** | React + Vite + Tailwind dark control-room shell, auth login/refresh flow, persistent `SIMULATED DEMO` badge, Overview KPI view, full-bleed Leaflet map with 20 rotating buses, 5 routes, stops, H3 hex overlay, and telemetry drawer. | `[MVP]` |
| **D2-A2** | **Ops Consoles** | Fleet & Device management pages (with one-time key modal), Routes & Stops page, Trip History & planned-vs-actual breadcrumb map, Alert triage workflow, Admin Audit Log viewer. | `[MVP]` |
| **D2-E1** | **Automated Test Suite** | Vitest + Supertest tests: ingestion dedup/out-of-order, H3 Lua atomicity + concurrency + reconciler, PostGIS deviation + overspeed cooldown, RBAC matrix, refresh token reuse, Socket.IO events. | `[MVP]` |
| **D2-E2** | **Stretch Enhancements** | Animated trip playback scrubber, multi-resolution H3 toggle (Res 7/8/9), User Management UI (`/users`), CSV export. | `[ADV]` |

---

## 4. Post-MVP Backlog (`[FUT]`)

- Socket.IO Redis Adapter for multi-instance API scaling.
- PostgreSQL monthly partitioning on `telemetry_points`.
- Hardware MQTT/TCP ingestion gateway.
- Predictive ETA & headway bunching analytics.

---

## 5. Dependency & Risk Watchpoints

1. **Docker CLI PATH:** In the inspected PowerShell environment, `docker` was not on `PATH`, though PostgreSQL (`5432`) and Redis (`6379`) are confirmed listening. All Phase 2 DB/Redis operations will connect over TCP directly (`127.0.0.1:5432` and `127.0.0.1:6379`).
2. **Environment Configuration:** `.env` currently defines only `POSTGRES_PASSWORD`. Phase 2 must append app secrets (`DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `DEVICE_KEY_PEPPER`, `CORS_ORIGIN`) without altering existing Postgres credentials.
3. **Timeboxing Rule:** If any Day 2 `[ADV]` item threatens test completion or security hardening, `[ADV]` items are deferred immediately while preserving 100% of `[MVP]` deliverables and tests.
