# TransitPulse — Complete Project Guide (Plain-English & Technical Walkthrough)

> **Who is this guide for?**  
> Anyone—whether a non-technical stakeholder, product manager, QA tester, or senior technical interviewer—who wants to understand **what TransitPulse is**, **what problems it solves**, **how to run it**, **how every page and field works**, **where every change reflects across the system**, and **the engineering thinking behind every decision**.
>
> **Simulation Notice:** TransitPulse uses **100% synthetic, simulated demonstration data** representing fictional bus corridors in Ahmedabad (`TP-101`–`TP-105`, `BUS-TP-001`–`BUS-TP-020`). It is not connected to any real transport authority or physical GPS hardware.

---

## 1. Definition & What Real-World Problems We Solved

### What is TransitPulse?
**TransitPulse** is a real-time GPS bus tracking and transit operations control room. Imagine a city bus control center where dispatchers watch 20 buses moving live on a map, spot buses driving too fast or going off their assigned route, see crowded bus clusters (heatmaps), inspect historical trips, and manage fleet vehicles and GPS tracking devices securely.

### What Problems Did We Solve?

| Real-World / Engineering Problem | What Usually Goes Wrong | How TransitPulse Solves It |
| :--- | :--- | :--- |
| **1. Database Overload from Live Map Polling** | If 100 dashboards ask the database *"Where are all 20 buses right now?"* every second while buses write GPS pings every 5 seconds, PostgreSQL gets overwhelmed. | **Split Memory vs. History:** PostgreSQL stores permanent history, while **Redis** (in-memory) holds the latest live location of every bus for sub-millisecond reads, and **Socket.IO** pushes updates live to browsers. |
| **2. Duplicate & Late ("Out-of-Order") GPS Signals** | Mobile networks retry dropped requests or deliver an old GPS packet 15 seconds late. Naive systems move the bus backward on the map or double-count trips. | **Two-Layer Deduplication + Monotonic Ordering:** Duplicate `(device, seq)` or `(device, timestamp)` packets are ignored. Late packets (`recordedAt < live.lastRecordedAt`) are saved into historical logs (`is_out_of_order = true`) for trip playback **without** moving the live bus backward. |
| **3. Broken Bus Density Heatmaps** | Moving a bus from Zone A to Zone B or losing signal can leave "ghost counts" (`-1` or stuck `1`) when two updates happen at the same time. | **Atomic Redis Lua Scripts + Self-Healing Reconciler:** Moving a bus or marking it offline updates both the old and new **Uber H3 Hexagon** inside one indivisible Redis Lua script, plus a 60s reconciler checks `SUM(H3 counts) == Online Buses`. |
| **4. Unrealistic Trip Distances (~296 km Bug)** | During testing, overlapping simulator runs and restarts caused multi-kilometer "teleportation jumps" to be added into trip distance totals. | **Velocity & Gap Guards:** Every step between GPS pings is checked for elapsed time (`<= 120s`), step distance (`<= 2,000 m`), and implied speed (`<= 130 km/h`). Impossible jumps are flagged (`distanceExcluded: true`) in telemetry metadata and omitted from trip totals and replay lines without deleting raw history. |
| **5. Alert Flooding** | A bus speeding for 5 minutes could spam dozens of identical `OPEN` alerts in the operator's queue. | **Incident Grouping + Auto-Recovery:** Repeated violations of the same type on the same bus update **one active incident** (`occurrenceCount` goes `1 → 2 → 3...`, updating `lastSeenAt`). When the bus drives normally for 2 consecutive pings, it auto-resolves (`AUTO` badge). |
| **6. Inconsistent Counts & Misleading Audit Logs** | Different screens showed different online bus numbers, and a failed login against an Admin email made the Audit Log look like the Admin caused the failure. | **Single Live Truth + Clean Audit Attribution:** All pages/APIs overlay Redis `tp:buses:online` and use sequence-guarded state merging. Failed logins always record `actor = ANONYMOUS` with `attemptedEmail` in metadata. |

---

## 2. Step-by-Step Local Setup Guide

### Prerequisites
- **Node.js 22+** (verified `v22.23.5`)
- **Docker Desktop** running the existing containers from `docker-compose.yml`:
  - PostgreSQL 17 + PostGIS 3.5.2 on `127.0.0.1:5432`
  - Redis 7.4 on `127.0.0.1:6379`

### Setup & Run Commands (From `C:\Projects\TransitPulse`)

1. **Install dependencies (only once):**
   ```bash
   npm install
   ```
2. **Ensure database schema & synthetic Ahmedabad seed data exist:**
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
   *This creates 3 demo users, 5 Ahmedabad routes (`TP-101`..`TP-105`), ~35 stops, 20 buses (`BUS-TP-001`..`020`), 20 GPS devices (`DEV-AHM-001`..`020`), and writes local simulated device keys to `.simulator-keys.json` (gitignored).*

3. **Start the 3 processes in separate terminals:**
   - **Terminal 1 — Backend API & WebSocket Server:**
     ```bash
     npm run dev:api
     ```
     Runs on `http://127.0.0.1:4000` (Swagger API docs at `http://localhost:4000/api/docs`).
   - **Terminal 2 — 20-Bus Simulated GPS Fleet (with fault injection):**
     ```bash
     npm run dev:sim -- --faults
     ```
     Sends 20 GPS pings every 5 seconds and periodically simulates overspeed (`BUS-TP-003`), route deviation (`BUS-TP-007`), duplicate/out-of-order packets (`BUS-TP-011`), and a 25s signal drop (`BUS-TP-019`).
   - **Terminal 3 — Frontend Control Room:**
     ```bash
     npm run dev:web
     ```
     Opens on `http://localhost:5173`.

4. **Demo Login Accounts:**
   - **Admin:** `admin@transitpulse.local` / `Admin@Transit2026!`
   - **Operator:** `operator@transitpulse.local` / `Operator@Transit2026!`
   - **Viewer:** `viewer@transitpulse.local` / `Viewer@Transit2026!`

---

## 3. Folder Structure (Plain-English Map)

```text
TransitPulse/
├── docker-compose.yml         # Runs PostgreSQL+PostGIS and Redis containers locally
├── .env                       # Local secrets & connection URLs (NEVER commit to Git)
├── .env.example               # Safe template showing what env variables are needed
├── .simulator-keys.json       # Auto-generated local API keys for the 20 simulated buses (gitignored)
├── .simulator-state.json      # Saves simulator bus positions so restarts resume smoothly (gitignored)
├── package.json               # Root workspace scripts (dev:api, dev:web, dev:sim, build, test)
│
├── packages/
│   └── shared/                # Code shared by Backend, Frontend, and Simulator
│       └── src/
│           ├── index.ts       # Shared Zod validation schemas, TypeScript types, Socket event names
│           └── ahmedabad-routes.ts  # Coordinates & stops for the 5 synthetic Ahmedabad corridors
│
├── apps/
│   ├── api/                   # Node.js + Express + TypeScript Backend (Modular Monolith)
│   │   ├── prisma/
│   │   │   ├── schema.prisma  # Database tables, relations, and enums
│   │   │   ├── migrations/    # SQL scripts creating PostGIS extensions, spatial indexes, incident columns
│   │   │   └── seed.ts        # Populates demo users, routes, stops, 20 buses, 20 devices
│   │   ├── src/
│   │   │   ├── config/        # Environment validator (env.ts), Pino logger, OpenAPI Swagger spec
│   │   │   ├── common/        # Crypto (scrypt + HMAC), custom error classes, auth/RBAC/rate-limit/Zod middleware
│   │   │   ├── infrastructure/# Prisma client, Redis client + Lua scripts, Socket.IO hub
│   │   │   ├── modules/       # Clean domain modules:
│   │   │   │   ├── auth/      # Login, rotating refresh tokens, logout, profile
│   │   │   │   ├── users/     # Admin user management
│   │   │   │   ├── fleet/     # Bus CRUD & route assignment
│   │   │   │   ├── devices/   # GPS device provisioning, bus binding, key rotation
│   │   │   │   ├── routes/    # Corridor PostGIS LineStrings, stops, speed/deviation rules
│   │   │   │   ├── tracking/  # GPS ingestion engine, live overview/analytics, 5s offline sweeper, 1h retention job
│   │   │   │   ├── heatmap/   # Uber H3 Resolution 8 hex calculations & drift reconciler
│   │   │   │   ├── alerts/    # Overspeed + PostGIS route deviation rules, incident grouping & auto-recovery
│   │   │   │   ├── trips/     # Trip lifecycle & chronological breadcrumb history
│   │   │   │   └── audit/     # Immutable security/mutation log with secret redaction
│   │   │   ├── app.ts         # Wires all Express middleware, routers, and Swagger
│   │   │   └── server.ts      # Starts HTTP server, Socket.IO, and background workers (sweeper, reconciler, retention)
│   │   └── tests/             # Vitest + Supertest automated integration & regression suites
│   │
│   ├── simulator/             # Standalone 20-bus Ahmedabad GPS generator
│   │   └── src/runner.ts      # Interpolates bus movement every 5s, injects faults, logs tick metrics
│   │
│   └── web/                   # React + Vite + Tailwind + Leaflet Control Room Frontend
│       └── src/
│           ├── api/client.ts  # Single-flight refresh retry, in-memory JWT, paginated bus fetcher
│           ├── context/       # TransitContext.tsx: single live store syncing REST + Socket.IO
│           ├── components/    # LoginView, LiveMapCanvas, BusTelemetryDrawer, ConfirmDialog, PageHeader
│           └── pages/         # Overview, LiveTracking, Fleet, Devices, Routes, Trips, Alerts, AuditLogs
│
├── .github/workflows/         # Automated CI (ci.yml) and Playwright E2E (e2e.yml) pipelines
├── tests/e2e/                 # Cross-browser Playwright UI, API, RBAC, Realtime & WCAG a11y suite
└── docs/                      # Planning, architecture, API, security, flowcharts, audit, QA reports, and guides
```

---

## 4. End-to-End System Workflow (How a GPS Ping Travels)

```text
[1. Simulator] ──(Every 5s: lat, lng, speed, heading, seq, recordedAt)──▶ [2. POST /api/v1/telemetry/ingest]
                                                                                  │
      ┌───────────────────────────────────────────────────────────────────────────┘
      ▼
[3. Security Gate]  Checks X-Device-Id + X-Device-Key (Redis cache -> PostgreSQL), rate limit, Zod bounds
      │
      ▼
[4. Dedup & Order]  Duplicate seq/time? -> Ignore (200). Older than live timestamp? -> Save history only (202).
      │
      ▼
[5. Distance Check] Computes meters from previous ping. Rejects >130 km/h or >2 km teleport jumps from trip distance.
      │
      ▼
[6. Storage + H3]   1) Saves row in PostgreSQL telemetry_points + updates Bus & Trip
                    2) Runs atomic Redis Lua: updates live hash, refreshes 20s TTL, moves H3 hex count (-1 old, +1 new)
      │
      ▼
[7. Spatial Alerts] Checks Overspeed (speed > route limit) & PostGIS ST_Distance (distance from route > buffer)
                    -> Groups into active incident OR auto-resolves after 2 compliant pings
      │
      ▼
[8. Live Push]      Socket.IO emits bus:telemetry, heatmap:update, alert:created / alert:updated to browsers!
      │
      ▼
[9. Offline Sweep]  Every 5s, OfflineSweeper checks if any online bus's 20s TTL expired -> marks OFFLINE & decrements H3
```

---

## 5. Page-by-Page Guide: Every Field & Where Changes Reflect

> For a complete table of **every button, input, toggle, confirmation modal, drawer, RBAC rule, and API side effect** across all 10 screens, see [UI_CONTROLS_AND_ACTIONS_REFERENCE.md](file:///c:/Projects/TransitPulse/docs/UI_CONTROLS_AND_ACTIONS_REFERENCE.md).

### 5.1 Global Top Command Bar & Expandable Sidebar (`App.tsx`)
- **Top Bar Elements:**
  - `SIMULATED DEMO DATA · AHMEDABAD CORRIDOR`: Constant reminder that no real public transit vehicles are shown.
  - **Last Synced Time (`HH:MM:SS`) & Refresh Button:** Shows when REST or WebSocket last updated state; clicking Refresh forces a full re-sync of all snapshots.
  - **WebSocket Pill (`WS: CONNECTED` / `DISCONNECTED`):** Green when live push is active. If disconnected, an amber banner appears and auto-reconnects + re-fetches missed snapshots.
  - **Online Fleet Counter (`20/20 ONLINE`):** Derived live from `TransitContext.buses`. Drops immediately when the Offline Sweeper marks a bus offline or an admin retires an active bus.
  - **Alerts Pill (`N ALERTS`):** Clicking jumps directly to the Alerts page.
  - **API Docs Link:** Opens interactive Swagger UI (`/api/docs`) in a new tab.
  - **Role Badge (`ADMIN` / `OPERATOR` / `VIEWER`) & Sign Out:** Shows current permission tier; Sign Out revokes the refresh token family in PostgreSQL & Redis and resets the browser URL cleanly to `/`.
- **Expandable Sidebar, Responsive Drawer & Deep Links:** Collapses to icons or expands on desktop, switches to a mobile hamburger drawer below `768px`, and syncs route slugs (`/overview`, `/live`, `/fleet`, `/devices`, `/routes`, `/trips`, `/alerts`, `/audit`) via History API (`pushState`/`popstate`). `Audit Logs` is visible **only to `ADMIN`**.

---

### 5.2 Login Page (`LoginView.tsx`)
- **Fields:** `Email`, `Password`, and **Quick-Fill Demo Role buttons** (`Admin`, `Operator`, `Viewer`).
- **What happens & where it reflects:**
  - Valid login issues an in-memory JWT access token (`15m`), sets an `HttpOnly` refresh cookie (`7d`), updates `users.last_login_at`, and records `AUTH_LOGIN_SUCCESS` in **Audit Logs**.
  - Wrong password records `AUTH_LOGIN_FAILED` in **Audit Logs** attributed to `anonymous / ANONYMOUS` (never falsely blamed on the Admin user).

---

### 5.3 Overview Dashboard (`OverviewPage.tsx`)
- **KPI Strip (6 Cards):** `Total Fleet`, `Online Buses`, `Offline Buses`, `Active Incidents`, `Mean Fleet Speed (km/h)`, `Active H3 Hexes`.
- **Fleet Health Distribution Bar:** Splits the fleet visually into **Nominal Online** (green), **Alerting Online** (amber), and **Offline** (gray).
- **Stored Telemetry Speed & Incident Trend (Last 60m):** Real 5-minute buckets queried from PostgreSQL `telemetry_points` and `alerts` (`GET /api/v1/tracking/analytics`). Hovering any bar shows exact average speed, max speed, sample count, and alert count.
- **Corridor Health Matrix:** Table of the 5 routes (`TP-101`–`TP-105`) showing corridor length, `Online / Total` buses, and live average speed.
- **Live Spatial Preview:** Interactive map preview; clicking a bus opens it directly in **Live Tracking**.
- **Active Incident Triage Feed:** Shows active incidents with `×Occurrences` count, `First seen` time, and 1-click **Acknowledge** (`ADMIN`/`OPERATOR`).
  - *Reflection:* Acknowledging an incident updates PostgreSQL `alerts`, broadcasts `alert:updated` via Socket.IO, and immediately updates **Live Tracking** and the **Alerts** page.

---

### 5.4 Live Tracking & H3 Heatmap (`LiveTrackingPage.tsx`, `LiveMapCanvas.tsx`, `BusTelemetryDrawer.tsx`)
- **Map Filter Bar:**
  - `Search`: Filters buses by fleet number or route code.
  - `Route Dropdown`: Filters map markers, routes, and Fleet Strip to one corridor.
  - `ALL / ONLINE / OFFLINE` toggle: Filters visible buses.
  - `Fit Fleet`: Automatically zooms/pans the map to frame all visible buses.
  - `Follow` (when a bus is selected): Locks the map camera onto that bus as it moves every 5s.
  - `Fullscreen`: Expands the tracking console to full screen.
- **Layer Panel & H3 Legend:**
  - Checkboxes: `Live Buses`, `H3 Heatmap`, `Corridors`, `Stops`, plus `Dark / OSM` map style switch.
  - **H3 Res-8 Density Layer:** Renders colored hexagons (~0.74 km² each) with centered bus count numbers (`1` blue, `2` amber, `3+` rose). Clicking any hexagon opens a popup listing the H3 ID, center coordinates, and active buses inside it.
  - **Bus Marker States:** Green arrow = Nominal Online; Amber `SPD` = Overspeed; Rose `DEV` = Route Deviation; Gray `OFF` = Offline.
- **Right Triage Rail & Vehicle Telemetry Drawer:**
  - Clicking a bus on the map or Fleet Strip opens the **Telemetry Drawer** showing: Speed, Heading, Assigned Route, Coordinates, H3 Cell ID, Last Seen time, Bound GPS Device UID & `seq`, Active Trip distance/max speed/point count, recent alerts, and a **"View Trip History & Replay"** button.

---

### 5.5 Fleet Management (`FleetPage.tsx`)
- **Summary Strip:** `Active Fleet`, `Online`, `Offline`, `Maintenance`.
- **Table & Filters:** Loads all fleet pages via `fetchAllBuses()`, filters by fleet #/plate/route, Route, or Connectivity, sorts by Fleet #/Status/Connectivity, and paginates (10/page). Clicking any row opens a **Bus Detail Drawer**.
- **Create / Edit Bus (`ADMIN` / `OPERATOR`):**
  - Fields: `Fleet Number`, `Registration Plate`, `Model`, `Capacity`, `Assigned Route`, `Operational Status` (`ACTIVE` / `MAINTENANCE` / `RETIRED`).
  - *Where changes reflect:*
    - Changing `Assigned Route` updates PostgreSQL `buses`, clears Redis `tp:device:auth` cache for that bus's device, writes `BUS_UPDATED` to **Audit Logs**, and updates route counts on **Overview**, **Routes**, and **Live Tracking**.
- **Retire Bus (`ADMIN` only, with Confirmation Dialog):**
  - Marks `operationalStatus = 'RETIRED'`, removes the bus immediately from Redis `tp:buses:online` & H3 counts (`mark_bus_offline.lua`), broadcasts `bus:offline` & `heatmap:update`, clears device auth cache (rejecting future telemetry with `409 DEVICE_UNBOUND`), logs `BUS_RETIRED` in **Audit Logs**, and excludes the bus from active `Bind to Bus` device dropdowns.

---

### 5.6 GPS Device Management (`DevicesPage.tsx`)
- **Summary Strip:** `Total Devices`, `Active Keys`, `Bound to Bus`, `Suspended / Revoked`.
- **Table & Detail Drawer:** Shows `Device UID`, masked `Key Prefix` (`tp_dev_...••••`), `Bound Bus`, `Firmware`, `Status`, and `Last Heartbeat`.
- **Provision Device (`ADMIN` only):**
  - Generates a cryptographic API key, stores only its HMAC-SHA256 hash + prefix in PostgreSQL, logs `DEVICE_PROVISIONED`, and shows the plaintext `X-Device-Id` / `X-Device-Key` **once** in a modal.
- **Rotate Key (`ADMIN` only, with Confirmation Dialog):**
  - Generates a new key, invalidates Redis `tp:device:auth:{deviceUid}` immediately so the old key fails with `401` right away, logs `DEVICE_KEY_ROTATED`, and reveals the new key once.
- **Suspend / Activate (`ADMIN` only, with Confirmation Dialog):**
  - Suspends or restores device ingestion (`403 Forbidden` while suspended) and clears Redis auth cache immediately.

---

### 5.7 Routes & Stops (`RoutesPage.tsx`)
- **Corridor Cards:** Shows each of the 5 routes (`TP-101`–`TP-105`), live `online / total` buses, PostGIS-computed length (km), `Max Speed (km/h)`, `Deviation Buffer (m)`, and stop count.
- **Corridor Map & Stop Sequence:** Displays the selected route's polyline, **numbered stop pins (`1..N`)**, **START / END** terminal markers, and an optional translucent **Deviation Corridor Buffer** overlay.
- **Edit Rules (`ADMIN` / `OPERATOR`):**
  - Fields: `Max Speed (km/h)` (`10–140`), `Deviation (m)` (`20–2000`).
  - *Where changes reflect:* Updates PostgreSQL `routes` and logs `ROUTE_UPDATED` in **Audit Logs** (note: cached device rules in Redis expire within up to 120s unless cache eviction is triggered).

---

### 5.8 Trip History & Replay (`TripsPage.tsx`)
- **Filters & Trip List:** Filter server-side by **Bus**, **Corridor/Route**, and **Trip Status** (`IN_PROGRESS`/`COMPLETED`/`CANCELLED`). Each card shows bus, status, point count, validated distance (km), duration, max speed, and alert count.
- **Map & Replay Controls:**
  - Dashed gray line = **Planned PostGIS Corridor**.
  - Solid colored segments = **Actual Traveled Path** (invalid teleportation gaps `> 120s`, `> 2,000 m`, or `> 130 km/h` are omitted rather than connected by misleading straight lines, with an `invalid gaps omitted` badge shown).
  - Amber dots = **Out-of-order archived points** (`isOutOfOrder = true`).
  - **Controls:** `Play / Pause`, `Reset`, speed selector (`1x`, `2x`, `4x`, `8x`), and timeline slider moving the green cursor marker along historical timestamps.

---

### 5.9 Alerts & Incidents (`AlertsPage.tsx`)
- **Summary Strip:** `Open Incidents`, `Acknowledged`, `Resolved`, `Active Critical`, `Active Warning`.
- **Filters:** Bus, Type (`OVERSPEED` / `ROUTE_DEVIATION`), Severity (`CRITICAL` / `WARNING`), Status (`OPEN` / `ACKNOWLEDGED` / `RESOLVED`), and `From / To` date-time pickers.
- **Incident Columns:** `First / Last Seen`, `Bus`, `Type`, `Severity`, `Count` (`×Occurrences`), `Peak / Limit`, `Message`, `Status` (with `AUTO` badge when auto-recovered).
- **Acknowledge / Resolve (`ADMIN` / `OPERATOR`):**
  - `Ack` moves `OPEN → ACKNOWLEDGED` and records your user ID + timestamp.
  - `Resolve` opens a resolution note dialog, moves status to `RESOLVED`, broadcasts `alert:updated` to **Overview** and **Live Tracking**, and records `ALERT_ACKNOWLEDGED` / `ALERT_RESOLVED` in **Audit Logs**.

---

### 5.10 Audit Logs (`AuditLogsPage.tsx` — `ADMIN` Only)
- **Filters:** Action keyword (`AUTH`, `DEVICE`, `BUS`, etc.), Resource type (`auth`, `bus`, `gps_device`, `route`, `alert`, `user`), `From / To` timestamps, and pagination.
- **Row Click:** Opens an inspection drawer showing actor email, role, resource ID, IP address, `X-Request-Id`, and redacted JSON metadata (passwords, tokens, and API keys are always replaced with `[REDACTED]`).

---

## 6. Engineering Mindset & Architectural Decisions ("Why We Built It This Way")

1. **Why a Modular Monolith (Express + TypeScript) instead of Microservices or Laravel?**
   - Within a strict **2-day deadline**, microservices add network serialization, distributed debugging, and container overhead without benefit at 20 buses. A Modular Monolith gives clean SOLID boundaries inside one process while remaining easy to split later. (Laravel was explicitly excluded by requirements.)
2. **Why PostgreSQL + PostGIS + Redis together?**
   - **PostgreSQL + PostGIS** excels at ACID relations, foreign keys, `GIST` spatial indexing, and geodetic `ST_Distance(::geography)` in true meters.
   - **Redis** excels at 20-second presence TTL leases, sub-millisecond deduplication, and atomic Lua counters (`EVALSHA`) so concurrent telemetry never corrupts H3 density counts.
3. **Why Uber H3 Hexagons instead of square grids or marker clustering?**
   - Every point in a hexagon has nearly uniform distance from the center (unlike squares with diagonal distortion), and H3 cell IDs (`8842cea645fffff`) are deterministic strings you can hash-count directly in Redis without spatial joins on read.
4. **Why Separate Auth Mechanisms for Humans vs. GPS Devices?**
   - Humans use short-lived JWTs (`15m`) + rotating `HttpOnly` refresh tokens with reuse-family revocation. GPS devices use static high-entropy `X-Device-Key` credentials stored as HMAC-SHA256 + pepper, cached in Redis for speed and revocable instantaneously.
5. **Why Incident Grouping + Velocity Guards?**
   - Real-world GPS tracking generates noisy spikes, restarts, and sustained violations. Guarding segment velocity keeps trip distances honest, and grouping repeated alerts keeps the control room calm and actionable.
6. **Why Automated Integration Tests Against Real PostGIS & Redis?**
   - Mocking SQL or Redis hides the hardest bugs (such as PostGIS syntax, `EVALSHA` key-count mismatches, and race conditions). Running Vitest + Supertest against `transitpulse_test` + Redis DB `1` proved every spatial and Lua invariant empirically.
