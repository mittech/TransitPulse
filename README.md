# TransitPulse — Real-Time Transit Intelligence Platform

> **Simulation Notice:** TransitPulse uses **100% synthetic, simulated demonstration data** representing fictional bus corridors across Ahmedabad (`TP-101` through `TP-105`, `BUS-TP-001` through `BUS-TP-020`). This project has **no affiliation with any real transport authority**.

TransitPulse is a full-stack real-time GPS fleet telemetry, spatial alerting, H3 density aggregation, and operational dispatch platform built as a **Modular Monolith** with **Node.js 22, Express, TypeScript, Prisma, PostgreSQL 17 + PostGIS 3.5, Redis 7.4 (Lua), Socket.IO, Uber H3, React, Vite, and Leaflet**.

---

## Architecture Overview

```mermaid
flowchart TB
    SIM["GPS Simulator / Telemetry Clients<br/>5s Tick · Fault Injection · Exponential Retry"]
    API["Express API + Socket.IO (/realtime)<br/>Modular Monolith · Zod · JWT HS256 + Rotating Refresh"]
    PG[("PostgreSQL 17 + PostGIS 3.5<br/>Authoritative Entities, Telemetry,<br/>Transactional Outbox, Spatial Routes, Alerts, Audit")]
    RD[("Redis 7.4<br/>Atomic Lua Live State & H3 Counts,<br/>20s Presence TTL, Rate Limits, JTI Revocation")]
    OUTBOX["TelemetryOutboxWorker + OfflineSweeper<br/>+ TelemetryRetentionJob"]
    WEB["React + Vite Control Room<br/>Lazy Modules · Safe-DOM Leaflet Map · H3 Overlay"]

    SIM -->|"POST /api/v1/telemetry/ingest<br/>(X-Device-Id / X-Device-Key)"| API
    API -->|"1. Atomic CTE:<br/>telemetry_points + telemetry_outbox"| PG
    API -->|"2. Atomic EVALSHA:<br/>update_bus_live_and_h3.lua"| RD
    API -->|"3. Socket.IO Push<br/>(Auth + Exp Timer + Room RBAC)"| WEB
    OUTBOX -->|"4. Recover PENDING / crashed entries<br/>Sweep offline TTLs & reconcile H3"| PG
    OUTBOX -->|"Atomic Lua reconcile_heatmap / mark_bus_offline"| RD
```

### Telemetry Processing & Outbox Recovery Pipeline

```mermaid
sequenceDiagram
    participant Sim as Simulator / GPS Device
    participant Auth as DeviceAuth + RateLimit
    participant PG as PostgreSQL (CTE)
    participant RD as Redis (Lua)
    participant Worker as TelemetryOutboxWorker
    participant WS as Socket.IO Hub

    Sim->>Auth: POST /api/v1/telemetry/ingest (seq, recordedAt, lat, lng, speed)
    Auth->>Auth: IP limiter (600/m) -> HMAC scrypt verify -> Device limiter (120/m)
    Auth->>RD: SET NX EX 300 dedup(deviceId, seq) (fails open to PG UNIQUE if Redis down)
    Auth->>PG: Single CTE inserts telemetry_points + telemetry_outbox ('PROCESSING')
    alt First time seeing point
        PG-->>Auth: point_id, outbox_id
        Auth->>RD: EVALSHA update_bus_live_and_h3.lua (monotonic timestamp+seq guard)
        alt Redis succeeds
            RD-->>Auth: transitionedOnline, hexChanged, counts
            Auth->>PG: Atomic tx: mark outbox 'PROCESSED' + update bus & trip metrics
            Auth->>WS: Emit bus:telemetry / heatmap:update / alert:created (HTTP 200)
        else Redis fails after PG commit
            Auth->>PG: Mark outbox 'PENDING' + backoff, delete Redis dedup key
            Auth-->>Sim: HTTP 202 { status: 'persisted_pending_recovery', outboxId }
            Note over Sim,Worker: Either client retry (ON CONFLICT -> recovers outbox)<br/>or TelemetryOutboxWorker drains PENDING/stale PROCESSING atomically
        end
    else Client retries same (device_id, recorded_at)
        PG-->>Auth: ON CONFLICT DO NOTHING -> inspects telemetry_outbox
        alt Outbox status != 'PROCESSED'
            Auth->>RD: Re-run outbox recovery pipeline immediately -> HTTP 200 (recoveredFromOutbox: true)
        else Outbox status == 'PROCESSED'
            Auth-->>Sim: HTTP 200 { status: 'duplicate_ignored' }
        end
    end
```

---

## Technology Choices & Design Rationale

| Component | Why Selected |
|---|---|
| **Node.js 22 + Express + TypeScript** | Shared Zod DTOs & types (`@transitpulse/shared`) across API, frontend, and simulator with native async I/O for concurrent telemetry + WebSockets. |
| **PostgreSQL 17 + PostGIS 3.5** | Authoritative ACID source of record plus native geodetic corridor distance queries (`ST_Distance`), `GIST` spatial indexing, and CTE-backed Transactional Outbox durability. |
| **Redis 7.4 + Lua (`EVALSHA`)** | Sub-millisecond live bus snapshots, 20-second presence TTL keys, rate-limit counters, access token `jti` revocation, and race-free atomic H3 cell counter increments/decrements/reconciliation. |
| **PostgreSQL Transactional Outbox** | Chosen over Kafka/BullMQ because telemetry failures typically stem from Redis unavailability; storing outbox state inside PostgreSQL ensures Redis outages never lose ingested coordinates. |
| **Uber `h3-js` (Res-8)** | Uniform hexagonal grid density (~0.74 km² cells) immune to viewport projection distortion. |
| **React 18 + Vite + Leaflet** | Fast route/page code splitting (`React.lazy` + vendor chunking) paired with explicit DOM node construction (`safeDom.ts`) to prevent stored XSS in map markers and tooltips. |

---

## Prerequisites (Windows & Cross-Platform)

- **Node.js `>= 22.0.0`** & `npm`
- **Docker Desktop** (Docker Compose v2) running Linux containers
- **Git**

---

## Installation & Running Locally (Windows PowerShell)

> Note: Keep existing PostgreSQL/Redis container volumes untouched (`docker compose down -v` will destroy persisted data — do **not** run destructive volume flags).

1. **Clone & configure environment variables**
   ```powershell
   Copy-Item .env.example .env
   ```
   Edit `.env` and set strong (`>= 32`-char) secrets for `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `DEVICE_KEY_PEPPER`, ensuring `DATABASE_URL` and `TEST_DATABASE_URL` match `POSTGRES_PASSWORD`.

2. **Start PostgreSQL (PostGIS 3.5) and Redis 7.4**
   ```powershell
   docker compose up -d
   ```

3. **Install dependencies, build `@transitpulse/shared`, and generate Prisma client**
   ```powershell
   npm ci
   npm run build --workspace=@transitpulse/shared
   npm run db:generate
   ```

4. **Run migrations & seed synthetic Ahmedabad dataset**
   *(Requires `@transitpulse/shared/dist/index.js`; `npm run db:seed` builds `@transitpulse/shared` automatically before seeding.)*
   ```powershell
   npm run db:migrate
   npm run db:seed
   ```
   Seeding writes `.simulator-keys.json` strictly for local simulator runs (test harnesses pass `{ writeSimulatorKeysFile: false }` so simulator keys are never clobbered).

5. **Build all workspaces (API, Web, Simulator)**
   ```powershell
   npm run build
   ```

6. **Start the live stack (three terminals)**
   ```powershell
   # Terminal 1 — API + Socket.IO + OutboxWorker + OfflineSweeper + RetentionJob
   npm run dev:api

   # Terminal 2 — 20-Bus Simulated Fleet with Fault Injection (--faults forwarded cleanly)
   npm run dev:sim -- --faults

   # Terminal 3 — Vite Control Room UI (http://localhost:5173)
   npm run dev:web
   ```
   Swagger/OpenAPI documentation is available at `http://localhost:4000/api/docs` and readiness health at `http://localhost:4000/api/v1/health/ready`.

### Isolated Test Database Setup (`transitpulse_test`)

Integration, concurrency, and load tests strictly require `TEST_DATABASE_URL` pointing to a `*_test` database and `TEST_REDIS_URL` on Redis DB `>= 1` (enforced by `apps/api/tests/helpers/test-db-guard.ts`; development DB fallback is blocked):

```powershell
docker exec -it transitpulse-postgres psql -U transitpulse_admin -d transitpulse -c "CREATE DATABASE transitpulse_test;"
$env:DATABASE_URL="postgresql://transitpulse_admin:<POSTGRES_PASSWORD>@127.0.0.1:5432/transitpulse_test?schema=public"; npm run db:migrate
```

### Demo Accounts (Seeded Synthetic Data Only)

- **Admin:** `admin@transitpulse.local` / `Admin@Transit2026!`
- **Operator:** `operator@transitpulse.local` / `Operator@Transit2026!`
- **Viewer:** `viewer@transitpulse.local` / `Viewer@Transit2026!`

---

## Simulator Scenarios & Fault Injection

Running `npm run dev:sim -- --faults` demonstrates:
- **Normal Corridor Traversal:** 20 buses interpolating smoothly along 5 Ahmedabad corridors (`TP-101`..`TP-105`), reversing cleanly at terminals without distance jumps.
- **Overspeed Bursts:** `BUS-TP-003` periodically transmits `82 km/h` (> route limit) -> `OVERSPEED` incident creation & hysteresis auto-recovery after 2 compliant pings.
- **Route Deviation:** `BUS-TP-007` shifts ~290m off-corridor (`PostGIS ST_Distance`) -> `ROUTE_DEVIATION` incident + auto-recovery upon corridor return.
- **GPS Signal Loss & Recovery:** `BUS-TP-019` drops 5 ticks (25s > 20s Redis TTL) -> `OfflineSweeper` marks bus `OFFLINE`, decrements H3 hex atomically -> bus recovers on tick 6.
- **Duplicate & Out-of-Order Packets:** `BUS-TP-011` replays current `seq` (`duplicate_ignored`) plus a 15s delayed packet (`202 out_of_order_archived`).
- **Validation Fault Probe:** `BUS-TP-015` sends out-of-bounds latitude (`199.9`) -> Zod rejects HTTP `400` without advancing vehicle `seq`.
- **Network / API Resilience:** `sendTelemetry` retries transient `5xx` / socket errors with exponential backoff and handles HTTP `202 persisted_pending_recovery`.

---

## Verification, Testing & Benchmarking

```powershell
npm run lint
npm run format:check
npm run build
npm test                  # Vitest unit + Supertest/Redis/PostGIS integration suites
npm run test:coverage     # Generates apps/api coverage report

# Playwright End-to-End (API, simulator, and web dev servers running)
npm run test:e2e:smoke    # Chromium smoke checks
npm run test:e2e          # Full cross-browser suite (Chromium, Firefox, WebKit, Mobile Chrome, Tablet)

# Progressive Telemetry Load Benchmark (isolated transitpulse_test DB + Redis DB 1)
npx tsx apps/api/scripts/load-test.ts --vehicles=20,100,500,1000 --ticks=2 --concurrency=64
```

---

## Security & Reliability Highlights

- **Stored XSS Prevention:** `apps/web/src/utils/safeDom.ts` constructs Leaflet icons, tooltips, and popups via `document.createElement` + `textContent`; `@transitpulse/shared` `safePlainText()` rejects HTML angle brackets (`<`, `>`) and control chars on API writes.
- **WebSocket Lifecycle Security:** Socket.IO verifies `HS256` JWTs at handshake, checks Redis `revokedJti`, tracks socket expiration timers (`auth:expired`), supports live `auth:refresh`, validates room UUID existence, and enforces `ADMIN` role for `subscribe:admin`.
- **Auth & Token Hardening:** Timing-safe dummy `scrypt` check on unknown emails, atomic single-use refresh token rotation (`updateMany` `revokedAt: null`), refresh tokens stored strictly in `httpOnly` cookies (never returned in JSON bodies), split IP vs authenticated-device ingestion rate limiters, and audit-log secret redaction.

---

## Production Deployment & Horizontal Scaling

See [`docs/DEPLOYMENT_GUIDE.md`](docs/DEPLOYMENT_GUIDE.md) for container builds (`apps/api/Dockerfile`, `docker-compose.prod.yml`), environment checklists, TLS/reverse-proxy `TRUST_PROXY` settings, and multi-instance scaling notes (`@socket.io/redis-adapter`, stateless API workers behind a load balancer, and PostgreSQL `TELEMETRY_RETENTION_DAYS` partitioning/pruning).

## Engineering Reports & Documentation (`docs/`)

- [`docs/CODE_REVIEW_REPORT.md`](docs/CODE_REVIEW_REPORT.md) — Findings, root causes, fixes, and verification status
- [`docs/SECURITY_AUDIT.md`](docs/SECURITY_AUDIT.md) — XSS, WebSocket auth, token rotation, DB test guard, and rate limiting
- [`docs/QA_TEST_REPORT.md`](docs/QA_TEST_REPORT.md) — Vitest, Playwright cross-browser, WCAG a11y, and UI screenshot verification
- [`docs/PERFORMANCE_TEST_REPORT.md`](docs/PERFORMANCE_TEST_REPORT.md) — 20–1,000 vehicle benchmarks, Redis Lua, query/bundle optimizations
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System design, outbox trade-offs, H3 Lua atomicity, and telemetry flow
- [`docs/DEPLOYMENT_GUIDE.md`](docs/DEPLOYMENT_GUIDE.md) — Windows dev setup, Docker production builds, and horizontal scaling
- [`docs/INTERVIEW_EXPLANATION.md`](docs/INTERVIEW_EXPLANATION.md) — Walkthrough, SOLID/patterns, and senior interview Q&A

---

## Troubleshooting

- **`TEST_DATABASE_URL` rejected:** Ensure `TEST_DATABASE_URL` points to a database ending in `_test` (e.g. `transitpulse_test`) and `TEST_REDIS_URL` uses DB `>= 1`. Never point tests at `transitpulse`.
- **429 rate-limit during rapid E2E re-runs:** Clear Redis rate-limit keys (`tp:rl:*`) in local dev or run `npm run test:e2e:smoke` first.
- **`npm run dev:sim -- --faults` missing faults flag:** Verify root `package.json` uses `"dev:sim": "tsx apps/simulator/src/runner.ts"`; confirm `[TransitPulse Simulator] ... faults=true` appears in startup logs.
