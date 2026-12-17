# TransitPulse — System Architecture

> **Simulation Notice:** TransitPulse is designed around **simulated GPS devices and synthetic Ahmedabad transit routes**. The architecture separates device ingestion from simulation runners so real hardware could be plugged in later without altering core domain logic.

---

## 1. Architectural Style: Modular Monolith

TransitPulse uses a **Modular Monolith** architecture on the backend (`apps/api`), paired with a code-split React single-page client (`apps/web`), an isolated GPS Simulator (`apps/simulator`), and shared Zod contracts (`packages/shared`).

### Why Modular Monolith?
- **Cohesion Without Distributed Overhead:** Single TypeScript deployment avoids RPC serialization overhead, cross-service schema drift, and distributed transactions while enforcing crisp module boundaries.
- **SOLID & Clean Separation:** Domain modules (`auth`, `users`, `fleet`, `devices`, `routes`, `tracking`, `heatmap`, `alerts`, `trips`, `audit`) isolate HTTP routers, business services, persistence queries, Lua scripts, and DTO schemas.
- **Independent Background Responsibilities:** `TelemetryOutboxWorker`, `OfflineSweeper`, and `TelemetryRetentionJob` run on non-overlapping timers with clean `start()` / `stop()` lifecycles wired in `apps/api/src/server.ts`.

---

## 2. High-Level System Architecture

```mermaid
flowchart TB
    subgraph Sim["Simulated Data Plane (Synthetic Ahmedabad)"]
        SIM["GPS Simulator<br/>20 Buses / 5 Routes / 5s Tick / --faults + Retry"]
    end

    subgraph Client["Presentation Tier (Browser)"]
        UI["React 18 + Vite (Lazy Chunks)<br/>Safe-DOM Leaflet + H3 Hex Layer + Ops Console"]
    end

    subgraph API["TransitPulse Modular Monolith (Node.js 22 + Express + TS)"]
        GW["HTTP Middleware Pipeline<br/>Helmet · CORS · Trust Proxy · RequestId · Split RateLimit · Auth/RBAC · Zod"]
        SIO["Socket.IO Server (/realtime)<br/>JWT HS256 · Revoked JTI · Expiry Timer · auth:refresh · Room RBAC"]

        subgraph Domains["Domain Modules"]
            AUTH["Auth & Users"]
            FLEET["Fleet & Devices"]
            ROUTES["Routes & Stops"]
            INGEST["GPS Ingestion &<br/>Outbox Tracking Engine"]
            HEAT["H3 Heatmap Engine"]
            ALERT["Spatial Alert Engine"]
            TRIPS["Trip Manager"]
            AUDIT["Audit Logger"]
        end

        SWEEP["Background Workers<br/>OutboxWorker (2s) · OfflineSweeper (5s) · H3 Reconciler (60s) · RetentionJob (1h)"]
    end

    subgraph Data["Containerized Infrastructure"]
        PG[("PostgreSQL 17 + PostGIS 3.5.2<br/>Authoritative Record<br/>Entities · Telemetry · telemetry_outbox · Alerts · Audit")]
        RD[("Redis 7.4<br/>Derived Live State · 20s TTL<br/>Atomic H3 Lua · Revoked JTIs · Cooldowns")]
    end

    SIM -->|"POST /api/v1/telemetry/ingest<br/>(X-Device-Id / X-Device-Key)"| GW
    UI -->|"REST JSON + httpOnly Cookie<br/>(JWT Bearer)"| GW
    UI <-->|"WebSocket / Socket.IO<br/>(JWT Auth + Proactive Reauth)"| SIO

    GW --> AUTH & FLEET & ROUTES & INGEST & HEAT & ALERT & TRIPS & AUDIT

    INGEST -->|"Atomic CTE: telemetry_points + telemetry_outbox"| PG
    INGEST -->|"Lua update_bus_live_and_h3.lua"| RD
    INGEST -->|"Atomic Tx: outbox PROCESSED + Bus + Trip"| PG
    INGEST -->|"Speed & PostGIS ST_Distance"| ALERT
    INGEST -->|"Emit bus:telemetry / heatmap:update"| SIO

    OUTBOX["TelemetryOutboxWorker<br/>FOR UPDATE SKIP LOCKED"] -.->|"Drains PENDING & stale PROCESSING"| PG
    OUTBOX -.->|"Replays Redis Lua"| RD

    HEAT -->|"Atomic reconcile_heatmap.lua"| RD
    ALERT -->|"Active incident marker + TTL"| RD
    ALERT -->|"Persist Incident + Audit"| PG
    SWEEP -->|"Scan Expired TTLs / Batch DB Offline Update"| RD & PG
```

---

## 3. Repository & Module Layout

```text
TransitPulse/
├── docker-compose.yml            # PostgreSQL/PostGIS & Redis (127.0.0.1 loopback)
├── docker-compose.prod.yml       # Production stack including non-root API service
├── .env.example                  # Documented environment template
├── package.json                  # npm workspaces root + direct tsx simulator runner
├── docs/                         # Specs, flowcharts, screenshots & engineering reports
├── packages/
│   └── shared/                   # Shared TS types, safePlainText Zod, Socket constants
├── apps/
│   ├── api/
│   │   ├── Dockerfile            # Multi-stage non-root node:22-alpine production image
│   │   ├── prisma/
│   │   │   ├── schema.prisma     # Authoritative PostgreSQL + OutboxStatus schema
│   │   │   ├── migrations/       # PostGIS GIST, telemetry index, telemetry_outbox
│   │   │   └── seed.ts           # Synthetic Ahmedabad routes, stops, fleet, users
│   │   ├── scripts/load-test.ts  # Progressive 20..1000 vehicle benchmark runner
│   │   └── src/
│   │       ├── config/           # Env validation (Zod), pino logger, swagger
│   │       ├── infrastructure/
│   │       │   ├── prisma.ts     # Prisma client wrapper
│   │       │   ├── redis.ts      # ioredis client, keys (incl. revokedJti) & Lua loader
│   │       │   ├── realtime.ts   # Socket.IO JWT expiry timers, jti revocation, RBAC rooms
│   │       │   └── lua/          # update_bus_live_and_h3, mark_bus_offline, reconcile_heatmap
│   │       ├── common/           # Error classes, auth/rateLimit/validate middleware, scrypt crypto
│   │       └── modules/          # auth, users, fleet, devices, routes, tracking, heatmap, alerts, trips, audit
│   ├── web/                      # React + Vite code-split SPA + safeDom.ts Leaflet rendering
│   └── simulator/                # Standalone GPS fleet generator with --faults & retry
└── tests/e2e/                    # Cross-browser Playwright + @axe-core/playwright + API specs
```

---

## 4. Transactional Outbox & Queue Architecture Trade-Offs

To eliminate the partial-failure split-brain bug (where PostgreSQL persisted a ping, Redis failed, and client retry wrongly returned `duplicate_ignored`), we evaluated four queuing options:

| Option | Verdict | Rationale & Trade-Off |
|---|---|---|
| **Redis Streams / BullMQ** | Rejected | When Redis itself is degraded/restarting, enqueuing to BullMQ/Redis Streams fails identically to direct Redis writes. |
| **Apache Kafka** | Rejected | Disproportionate operational footprint (ZooKeeper/KRaft brokers, consumer groups, schema registry) for a 20–1,000 vehicle Modular Monolith. |
| **In-memory retry queue** | Rejected | Lost on API restart or crash, causing permanent state drift between PostgreSQL and Redis heatmaps. |
| **PostgreSQL Transactional Outbox (`telemetry_outbox`)** | **Selected** | Written inside a **single atomic PostgreSQL CTE** alongside `telemetry_points`. Survives Redis outages and Node process crashes; recovered either immediately on device retry (`ON CONFLICT` -> inspect outbox) or asynchronously by `TelemetryOutboxWorker` (`FOR UPDATE SKIP LOCKED` + exponential backoff up to 60s, dead-lettered to `FAILED` after `OUTBOX_MAX_ATTEMPTS`). |

### Why H3 Counters Never Double-Count During Retries
1. `update_bus_live_and_h3.lua` checks `(lastRecordedAt, seq)` inside Redis before touching `buses:online` or `h3:res8:counts`, rejecting older or duplicate state transitions atomically with `{-1}`.
2. Relational bus/trip updates run inside `prisma.$transaction` with `UPDATE telemetry_outbox SET status = 'PROCESSED' WHERE id = ... AND status <> 'PROCESSED' RETURNING id`, guaranteeing `distance_meters` and `point_count` increment **at most once** per point even across crash/retry races.
3. Periodic drift repair runs via `reconcile_heatmap.lua` inside a single Redis Lua execution (`EVALSHA`) reading `buses:online` and `bus:h3:{busId}` atomically, preventing concurrent telemetry updates from being overwritten by stale Node-side snapshots.
