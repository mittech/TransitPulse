# TransitPulse — System Architecture

> **Simulation Notice:** TransitPulse is designed around **simulated GPS devices and synthetic Ahmedabad transit routes**. The architecture separates device ingestion from simulation runners so real hardware could be plugged in later without altering core domain logic.

---

## 1. Architectural Style: Modular Monolith

TransitPulse uses a **Modular Monolith** architecture on the backend (`apps/api`), paired with a single-page React client (`apps/web`) and an isolated GPS Simulator (`apps/simulator`) inside a clean monorepo workspace.

### Why Modular Monolith for a 2-Day MVP?
- **Speed & Cohesion:** Single deployable TypeScript process avoids distributed RPC overhead, schema drift, and multi-service orchestration while maintaining crisp module boundaries.
- **SOLID & Clean Boundaries:** Each business domain (`auth`, `fleet`, `devices`, `routes`, `tracking`, `heatmap`, `alerts`, `trips`, `audit`) owns its controller, service, repository interfaces, Zod DTOs, and unit tests.
- **Split-Ready:** Modules communicate via typed TypeScript service interfaces and an internal domain event bus (`EventEmitter` / typed dispatcher), enabling future extraction of `tracking` or `alerts` into standalone workers if scale demands.

---

## 2. High-Level System Architecture

```mermaid
flowchart TB
    subgraph Sim["Simulated Data Plane (Synthetic Ahmedabad)"]
        SIM["GPS Simulator<br/>20 Buses / 5 Routes / 5s Tick"]
    end

    subgraph Client["Presentation Tier (Browser)"]
        UI["React + Vite + Tailwind CSS<br/>Leaflet Map + H3 Hex Layer + Ops Console"]
    end

    subgraph API["TransitPulse Modular Monolith (Node.js 22 + Express + TS)"]
        GW["HTTP Middleware Pipeline<br/>Helmet · CORS · RequestId · RateLimit · Auth/RBAC · Zod"]
        SIO["Socket.IO Server<br/>JWT Handshake · Role Rooms"]

        subgraph Domains["Domain Modules"]
            AUTH["Auth & Users"]
            FLEET["Fleet & Devices"]
            ROUTES["Routes & Stops"]
            INGEST["GPS Ingestion &<br/>Tracking Engine"]
            HEAT["H3 Heatmap Engine"]
            ALERT["Spatial Alert Engine"]
            TRIPS["Trip Manager"]
            AUDIT["Audit Logger"]
        end

        SWEEP["Background Workers<br/>Offline Sweeper (5s) · H3 Reconciler (60s) · Retention Purge (1h)"]
    end

    subgraph Data["Existing Containerized Infrastructure"]
        PG[("PostgreSQL 17 + PostGIS 3.5.2<br/>Authoritative System of Record<br/>Entities · Telemetry · Alerts · Audit")]
        RD[("Redis 7.4<br/>Derived Live State · Presence TTL<br/>Atomic H3 Lua Counters · Cooldowns")]
    end

    SIM -->|"POST /api/v1/telemetry/ingest<br/>(Device API Key)"| GW
    UI -->|"REST HTTPS/JSON<br/>(JWT Bearer)"| GW
    UI <-->|"WebSocket / Socket.IO<br/>(JWT Auth)"| SIO

    GW --> AUTH
    GW --> FLEET
    GW --> ROUTES
    GW --> INGEST
    GW --> HEAT
    GW --> ALERT
    GW --> TRIPS
    GW --> AUDIT

    INGEST -->|"Lua Atomic Update + TTL"| RD
    INGEST -->|"Persist Telemetry Point"| PG
    INGEST -->|"Eval Speed & PostGIS ST_Distance"| ALERT
    INGEST -->|"Update H3 Hex Count"| HEAT
    INGEST -->|"Emit bus:telemetry / bus:online"| SIO

    HEAT -->|"EVALSHA Atomic Hex Counter"| RD
    ALERT -->|"Cooldown Check"| RD
    ALERT -->|"Persist Alert"| PG
    ALERT -->|"Emit alert:created"| SIO

    SWEEP -->|"Scan Expired TTLs & Reconcile"| RD
    SWEEP -->|"Mark Offline / Emit bus:offline"| SIO
    SWEEP -->|"Sync Offline Status"| PG

    AUTH & FLEET & ROUTES & TRIPS & AUDIT --> PG
    AUTH -->|"Refresh / Revocation / Cache"| RD
```

---

## 3. Repository & Module Layout

```text
TransitPulse/
├── docker-compose.yml            # Existing PostgreSQL/PostGIS & Redis (untouched)
├── .env                          # Existing secrets (untouched)
├── .env.example                  # Documented env template (safe defaults)
├── package.json                  # npm workspaces root
├── docs/                         # Phase 1 architecture & planning specs
├── packages/
│   └── shared/                   # Shared TypeScript types, constants, Zod primitives
├── apps/
│   ├── api/                      # Express + Socket.IO + Prisma Modular Monolith
│   │   ├── prisma/
│   │   │   ├── schema.prisma     # Authoritative relational schema + PostGIS annotations
│   │   │   ├── migrations/       # SQL migrations (incl. PostGIS extensions & GIST indexes)
│   │   │   └── seed.ts           # Synthetic Ahmedabad routes, stops, 20 buses, 20 devices, users
│   │   └── src/
│   │       ├── config/           # Env validation (Zod), logger (pino), swagger
│   │       ├── infrastructure/   # Prisma client, Redis client, Lua script loader, Socket.IO
│   │       ├── common/           # Error classes, middleware (auth, rbac, validate, rateLimit, audit)
│   │       ├── modules/
│   │       │   ├── auth/
│   │       │   ├── users/
│   │       │   ├── fleet/
│   │       │   ├── devices/
│   │       │   ├── routes/
│   │       │   ├── tracking/     # Ingestion pipeline + live state + offline sweeper
│   │       │   ├── heatmap/      # h3-js + Redis Lua counters + reconciliation
│   │       │   ├── alerts/       # Overspeed & PostGIS route deviation engine
│   │       │   ├── trips/        # Trip lifecycle & telemetry history
│   │       │   └── audit/        # Immutable audit trail
│   │       ├── app.ts            # Express app composition
│   │       └── server.ts         # HTTP + Socket.IO + background worker bootstrap
│   ├── web/                      # React + Vite + Tailwind + Leaflet + Socket.IO client
│   │   └── src/
│   │       ├── api/              # Typed REST client + token refresh interceptor
│   │       ├── socket/           # Socket.IO hook & live store synchronization
│   │       ├── components/       # Control-room shell, map layers, drawers, tables
│   │       ├── pages/            # Overview, LiveMap, Fleet, Devices, Routes, Trips, Alerts, Audit
│   │       └── stores/           # Auth context + live telemetry/heatmap/alert state
│   └── simulator/                # Standalone 20-bus Ahmedabad GPS simulator
│       └── src/
│           ├── routes-data.ts    # Interpolated synthetic waypoints along 5 corridors
│           ├── bus-agent.ts      # Kinematic motion, jitter, fault injection
│           └── runner.ts         # 5s scheduler & HTTP ingestion client
```

---

## 4. Live Tracking End-to-End Workflow

```mermaid
sequenceDiagram
    autonumber
    participant SIM as GPS Simulator (Bus)
    participant API as Express Ingestion Controller
    participant ENG as Tracking Engine
    participant RD as Redis (Live State + H3 Lua)
    participant PG as PostgreSQL + PostGIS
    participant ALT as Alert Engine
    participant SIO as Socket.IO Hub
    participant UI as Operator Browser

    SIM->>API: POST /api/v1/telemetry/ingest (Device Key + GPS JSON)
    API->>API: Zod Validation + Device Auth + Rate Limit
    API->>ENG: processTelemetry(payload)
    ENG->>RD: Check Idempotency Key (deviceId + seq / recordedAt)
    alt Duplicate Event
        RD-->>ENG: Exists
        ENG-->>API: 200 OK (duplicate_ignored)
    else New Event
        ENG->>RD: Fetch current tp:bus:live:{busId}.lastRecordedAt
        alt Out-of-Order (recordedAt < lastRecordedAt)
            ENG->>PG: INSERT telemetry_points (is_out_of_order = true)
            ENG-->>API: 202 Accepted (out_of_order_archived)
        else In-Order Event
            ENG->>ENG: Compute h3Cell = latLngToCell(lat, lng, 8)
            ENG->>RD: EVALSHA update_bus_live_and_h3.lua
            Note over RD: Atomically updates bus hash, refreshes 20s TTL,<br/>decrements prevHex, increments newHex, tracks online set
            RD-->>ENG: { transitionedOnline, prevHex, newHex, hexDelta }
            ENG->>PG: INSERT telemetry_points (PostGIS Point 4326) + UPDATE trip stats
            ENG->>ALT: evaluateRules(bus, route, point, speed)
            ALT->>PG: ST_Distance(point::geography, route.geom::geography)
            alt Overspeed or Deviation > Threshold (and cooldown clear)
                ALT->>RD: SETNX cooldown key (TTL 60s)
                ALT->>PG: INSERT alerts
                ALT->>SIO: Emit alert:created
            end
            ENG->>SIO: Emit bus:telemetry (+ bus:online / heatmap:update)
            SIO-->>UI: Push live updates over WebSocket
            ENG-->>API: 200 OK (processed)
        end
    end
```

---

## 5. SOLID & Separation of Concerns Mapping

| Principle | Concrete Application in TransitPulse |
| :--- | :--- |
| **Single Responsibility (SRP)** | `IngestionController` only handles HTTP parsing/response; `TrackingService` orchestrates deduplication/ordering; `HeatmapService` owns H3 indexing and Redis Lua execution; `DeviationRule` evaluates spatial corridor distance. |
| **Open/Closed (OCP)** | Alert evaluation uses an `AlertRule` interface (`OverspeedRule`, `RouteDeviationRule`). New rules (e.g., `IdleTimeoutRule`) can be registered without modifying the ingestion pipeline. |
| **Liskov Substitution (LSP)** | Repository interfaces (`ITelemetryRepository`, `ILiveStateStore`) allow swapping real PostgreSQL/Redis implementations with in-memory or test doubles cleanly. |
| **Interface Segregation (ISP)** | `DeviceAuthService` exposes only device credential verification to ingestion, separate from user JWT `AuthService` and `FleetService`. |
| **Dependency Inversion (DIP)** | Domain services depend on TypeScript interfaces (`LiveStateStore`, `SpatialQueryPort`, `EventPublisher`), wired together in an explicit composition root (`container.ts`). |

---

## 6. Authoritative vs. Derived Data Boundary

| Concern | PostgreSQL + PostGIS (Authoritative) | Redis 7.4 (Derived / Ephemeral) |
| :--- | :--- | :--- |
| **Role** | Durable system of record | Sub-millisecond live view & coordination |
| **Data** | Users, Refresh Tokens, Buses, Devices, Routes, Stops, Trips, `telemetry_points`, Alerts, Audit Logs | `tp:bus:live:{busId}`, `tp:bus:ttl:{busId}`, `tp:buses:online`, `tp:h3:res8:counts`, `tp:bus:h3:{busId}`, `tp:ingest:dedup:*`, `tp:alert:cooldown:*`, `tp:alert:active:*`, `tp:device:auth:*`, `tp:auth:revoked_family:*`, `tp:user:status:*` |
| **Recovery** | Persistent Docker volume (`postgres_data`) | Rebuilt from latest DB states / reconciled by `HeatmapReconciler` |

---

## 7. Technical Risks, Assumptions & Mitigations

| Risk | Likelihood | Impact | Mitigation |
| :--- | :---: | :---: | :--- |
| **Prisma & PostGIS Friction** | High | Medium | Prisma handles relational tables; spatial columns (`geometry`) use `Unsupported` + strongly-typed parameterized `$queryRaw` queries verified by integration tests. |
| **Heatmap Counter Drift on Crash/Expire** | Medium | High | All live transitions use a single atomic Redis Lua script; offline sweeper decrements expired buses atomically; 60s reconciler heals any drift from `tp:buses:online`. |
| **2-Day Time Constraint** | High | High | Strict Tier 1 MVP boundary; simulator and seed scripts prioritized early on Day 1 so UI and tests iterate against real streaming data. |
| **OSM Tile Rate Limits / Offline Demo** | Low | Medium | Standard Leaflet OSM usage with clean attribution; graceful error tile fallback and configurable tile URL via `VITE_MAP_TILE_URL`. |
| **Clock Skew in Simulated/Device Pings** | Medium | Low | Allow bounded future skew (e.g., +30s) in Zod validation; reject wildly invalid timestamps. |
