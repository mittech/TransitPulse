# TransitPulse — Product Requirements Document (PRD)

> **Simulation Notice:** TransitPulse uses **100% synthetic, simulated demonstration data** modeling fictional transit corridors in **Ahmedabad, India**. This platform is an independent technical assessment project and has **no affiliation, endorsement, or integration with any real transport authority** (including AMTS, Janmarg/BRTS, GSRTC, or any municipal agency).

---

## 1. Executive Summary

**TransitPulse — Real-Time Transit Intelligence Platform** is a full-stack GPS bus tracking, fleet telemetry, spatial analytics, and operational alerting portal built for transit control centers. Designed as a senior developer technical assessment under a strict **48-hour (2-day) MVP delivery window**, TransitPulse demonstrates production-grade backend engineering, geospatial computing (PostGIS + H3), atomic real-time state management (Redis + Lua + Socket.IO), role-based security, and a purpose-built transit operations UI.

The platform ingests telemetry every **5 seconds** from **20 simulated GPS devices** operating across **5 synthetic Ahmedabad bus routes**, persists authoritative history in **PostgreSQL 17 / PostGIS 3.5.2**, maintains derived live state and atomic H3 hex-bin density counters in **Redis 7.4**, detects **overspeed**, **route deviation**, and **online/offline transitions**, and streams live updates to operators over **Socket.IO**.

---

## 2. Problem Statement

Urban transit operators require a unified operational picture to monitor fleet health, detect schedule/route anomalies immediately, and analyze vehicle clustering without polling-heavy database bottlenecks or inaccurate live metrics.

Key engineering challenges addressed by TransitPulse:
1. **Write-Heavy Telemetry vs. Read-Heavy Dashboards:** Direct database polling for live map state does not scale; Redis must serve derived real-time state while PostgreSQL remains the durable system of record.
2. **Duplicate & Out-of-Order GPS Events:** Network retries and cellular jitter cause duplicate packets and delayed frames. Naive ingestion corrupts live vehicle positions, heading, speed, and heatmap counters.
3. **Atomic Spatial Aggregation:** Moving a bus from H3 cell $A$ to H3 cell $B$ or marking a bus offline must never leak or double-count heatmap hex totals.
4. **Geospatial Rule Evaluation:** Determining whether a bus has deviated from a multi-segment route requires accurate geodetic distance calculation (PostGIS geography), not planar Euclidean approximations.
5. **Security & Accountability:** Ingestion endpoints must authenticate devices and enforce rate limits; human portals must enforce RBAC (`ADMIN`, `OPERATOR`, `VIEWER`) and record immutable audit logs.

---

## 3. Target Personas & Roles

| Role | Persona | Primary Goals | Access Level |
| :--- | :--- | :--- | :--- |
| **Admin** | Transit Systems Administrator | Manage users, roles, fleet vehicles, GPS device credentials/API keys, routes/stops, and inspect security audit logs. | Full Read/Write + User/Device/Security Admin |
| **Operator** | Control Room Dispatcher | Monitor live map & heatmap, triage/acknowledge overspeed and route deviation alerts, manage trips, inspect vehicle telemetry & history. | Read All + Operational Mutations (Acknowledge alerts, manage trips, assign buses) |
| **Viewer** | Operations Analyst / Stakeholder | View overview KPIs, live bus map, H3 heatmap, routes, and trip history in read-only mode. | Read-Only (No mutations, no device secrets, no audit logs) |
| **GPS Device (Machine)** | Simulated Onboard Telemetry Unit | Stream authenticated GPS pings (`lat`, `lng`, `speed`, `heading`, `seq`, `recordedAt`) every 5 seconds. | Ingestion-only (`POST /api/v1/telemetry/ingest`) |

---

## 4. Scope Prioritization (2-Day Delivery Model)

To guarantee a working, tested, secure product within **2 days**, scope is strictly tiered:

### 4.1 Tier 1: Mandatory MVP (Must Ship in 48 Hours)
- **Authentication & RBAC:** JWT access + refresh tokens, `ADMIN` / `OPERATOR` / `VIEWER` role guards, Zod input validation, rate limiting, password hashing (Argon2id/bcrypt).
- **Database & Seeded Simulation Domain:** PostgreSQL + PostGIS schema via Prisma + SQL migrations; seeded **5 synthetic Ahmedabad routes**, **stops**, **20 simulated buses**, and **20 GPS devices** with hashed device keys.
- **Secure GPS Ingestion Engine:** `POST /api/v1/telemetry/ingest` with device authentication, Zod schema validation, duplicate suppression, out-of-order handling (persist history if valid, never regress live Redis state), and PostgreSQL telemetry persistence.
- **Real-Time Live State & WebSockets:** Redis live vehicle state, online/offline TTL tracking + background reconciler, Socket.IO real-time broadcasts (`bus:telemetry`, `bus:offline`, `bus:online`, `alert:created`).
- **Spatial Alert Engine:**
  - **Overspeed Alert:** Speed exceeds route/global threshold (with cooldown/hysteresis).
  - **Route Deviation Alert:** PostGIS `ST_Distance` from bus point to assigned route `LineString` exceeds corridor buffer (e.g., 150 m).
  - Alert acknowledgment workflow (`OPEN` → `ACKNOWLEDGED` → `RESOLVED`).
- **H3 Bus Density Heatmap:** `h3-js` hex indexing (Resolution 8 primary), atomic Redis Lua counter updates on cell transition and offline expiration, REST + Socket.IO heatmap updates rendered on Leaflet.
- **Core Management APIs & UI:**
  - Overview Dashboard (KPI strip, active alerts, fleet status breakdown, recent activity)
  - Live Tracking Map (20 simulated buses, smooth marker updates, route polylines, stops, telemetry slide-over drawer)
  - H3 Heatmap Overlay (toggleable hex density layer)
  - Fleet Management (list, create/edit bus, assign route/device)
  - GPS Device Management (list, register, rotate key, bind/unbind bus)
  - Routes & Stops Viewer/Manager (5 Ahmedabad corridors, stop sequence)
  - Trip History & Playback (trip list, historical route breadcrumb trail)
  - Audit Log Viewer (`ADMIN` only)
- **GPS Simulator Runner:** Standalone TypeScript simulator (`20` buses across `5` routes, `5s` cadence, injecting synthetic overspeed, deviation, duplicate, out-of-order, and temporary disconnect scenarios).
- **API Documentation & Automated Tests:** OpenAPI/Swagger UI (`/api/docs`) + Vitest & Supertest suite covering ingestion edge cases, H3 atomicity, RBAC, and alert rules.

### 4.2 Tier 2: Advanced Features (If Ahead of Schedule in Day 2)
- Multi-resolution H3 zoom switching (Resolution 7 city-wide vs. Resolution 9 corridor-level).
- Animated trip playback scrubber (play/pause, 1x/4x/8x speed) with time-series speed chart.
- User management UI (`ADMIN` creating/disabling operator & viewer accounts).
- Bulk CSV/JSON export for trip telemetry and audit logs.
- Configurable per-route speed limits and deviation corridor radii in UI.

### 4.3 Tier 3: Future Scope (Post-MVP)
- Horizontal scaling via Socket.IO Redis Adapter (`@socket.io/redis-adapter`) and partitioned TimescaleDB/PostgreSQL telemetry tables.
- Predictive ETA & headway bunching detection using historical segment travel times.
- Hardware protocol gateways (MQTT/TCP binary parsers for Teltonika/GT06 devices).
- Multi-tenant agency isolation and SSO (OIDC/SAML).
- Automated geofence scheduling and driver shift management.

---

## 5. Synthetic Ahmedabad Simulation Domain

All entities represent a **fictional simulated transit network** across recognizable Ahmedabad corridors (strictly synthetic):

| Route Code | Synthetic Corridor Name | Approximate Span | Simulated Buses |
| :--- | :--- | :--- | :--- |
| **TP-101** | SG Highway Express (Sarkhej ↔ Vaishnodevi Circle) | ~18.5 km | 4 buses |
| **TP-102** | Ashram Road Heritage Line (Vasna ↔ Sabarmati Ashram ↔ Chandkheda) | ~15.0 km | 4 buses |
| **TP-103** | Central Loop (Kalupur Station ↔ Lal Darwaza ↔ CG Road ↔ Paldi) | ~11.2 km | 4 buses |
| **TP-104** | East-West Connector (Naroda ↔ Bapunagar ↔ Kalupur ↔ Vastrapur ↔ Bopal) | ~21.0 km | 4 buses |
| **TP-105** | Riverfront South Line (Maninagar ↔ Kankaria ↔ Paldi ↔ Satellite) | ~13.8 km | 4 buses |

- **Total Simulated Fleet:** 20 buses (`BUS-TP-001` through `BUS-TP-020`)
- **Total Simulated GPS Devices:** 20 devices (`DEV-AHM-001` through `DEV-AHM-020`)
- **Nominal Telemetry Rate:** 1 ping / 5 seconds / bus = **4 messages/second** steady state.
- **Simulated Fault Injection:** Configurable simulator flags to trigger overspeed bursts, off-route detours, duplicate sequence retries, delayed out-of-order packets, and momentary offline blackouts for live verification.

---

## 6. Success Metrics (Technical Assessment)

| Criterion | Target |
| :--- | :--- |
| **MVP Completeness** | All Tier 1 features working end-to-end with 20 simulated buses live on map. |
| **Data Consistency** | Zero H3 heatmap counter drift under concurrent updates and offline expirations. |
| **Telemetry Integrity** | 100% rejection of malformed/unauthenticated pings; duplicate & out-of-order pings never corrupt Redis live state. |
| **Security Posture** | Strict RBAC enforcement, parameterized SQL only, rate-limited auth & ingestion, zero leaked secrets. |
| **Test Verification** | Automated Vitest + Supertest suite passing on core ingestion, H3 Lua atomicity, PostGIS alerts, and RBAC. |
| **UI Quality** | Cohesive, original control-room interface with clear simulated-data badging and responsive ergonomics. |

---

## 7. Conflicting Requirements, Assumptions & Dependencies

### 7.1 Identified Conflicts & Trade-offs
1. **2-Day Deadline vs. Enterprise Feature Breadth:** Delivering 11+ functional areas alongside PostGIS, H3 Lua atomicity, RBAC, Swagger, and automated tests in 48 hours risks shallow quality if over-engineered.
   - *Resolution:* Modular monolith architecture with strict Tier 1 vs. Tier 2 separation; prioritize rock-solid ingestion, Redis/H3, PostGIS alerts, RBAC, and core control-room UI first.
2. **Prisma ORM vs. PostGIS Spatial Types & Raw SQL:** Prisma does not natively model PostGIS `geometry`/`geography` queries (`ST_Distance`, `ST_MakeLine`, `GIST` lookups).
   - *Resolution:* Use Prisma for relational CRUD and migrations, combined with strongly-typed, parameterized `$queryRaw` / `$executeRaw` repositories for PostGIS spatial operations.
3. **Stateless JWT vs. Immediate Token Revocation:** Pure stateless JWTs cannot be revoked mid-TTL upon user deactivation or role change.
   - *Resolution:* Short-lived access tokens (15 min) + stateful hashed refresh tokens stored in PostgreSQL/Redis with explicit revocation on logout/role change/password reset.

### 7.2 Key Assumptions
- Existing Docker Desktop containers (`transitpulse-postgres` on `127.0.0.1:5432` and `transitpulse-redis` on `127.0.0.1:6379`) remain running and healthy.
- `.env` currently holds `POSTGRES_PASSWORD`; additional application environment variables (`DATABASE_URL`, `REDIS_URL`, `JWT_*`, etc.) will be configured cleanly during Phase 2 without modifying container definitions.
- Note from workspace inspection: `docker` CLI was not present on the default PowerShell `PATH` in the current shell session; database/Redis connectivity will be verified directly via TCP/Prisma/Redis clients during Phase 2, or via Docker Desktop UI if needed.
- Map tiles use public OpenStreetMap tile servers (`tile.openstreetmap.org`) with proper attribution and fallback handling if offline.

### 7.3 External Dependencies
- Node.js `v22.23.5` (verified installed)
- PostgreSQL 17 + PostGIS 3.5.2 (`transitpulse-postgres`)
- Redis 7.4 (`transitpulse-redis`)
- OpenStreetMap tile service (browser runtime)
