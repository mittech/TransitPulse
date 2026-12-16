# TransitPulse — Non-Functional Requirements

---

## 1. Performance & Latency

| ID | Category | Requirement | Target / Measurement |
| :--- | :--- | :--- | :--- |
| `NFR-PERF-01` | Ingestion Throughput | Support steady-state 20 buses @ 5s (4 req/s) and burst simulation up to **200 req/s** on local single-node hardware. | Verified via load/integration benchmark script. |
| `NFR-PERF-02` | Ingestion Latency | `POST /api/v1/telemetry/ingest` p95 response time (validate + Redis Lua + PostGIS check + DB insert). | **≤ 50 ms** p95 under normal load. |
| `NFR-PERF-03` | Live State Read | `GET /api/v1/tracking/live` and `GET /api/v1/heatmap/live` served entirely from Redis without querying historical telemetry tables. | **≤ 20 ms** p95 server processing. |
| `NFR-PERF-04` | Real-Time Fanout | End-to-end latency from telemetry ingestion acceptance to Socket.IO client receipt. | **≤ 250 ms** on localhost/LAN. |
| `NFR-PERF-05` | Historical Query | Trip breadcrumb query (`GET /api/v1/trips/:id/telemetry`, up to 5,000 points) using composite index `(trip_id, recorded_at)`. | **≤ 150 ms** p95. |

---

## 2. Scalability & Resource Efficiency

| ID | Category | Requirement |
| :--- | :--- | :--- |
| `NFR-SCAL-01` | Stateless API Tier | Express application holds no in-process session state; all live tracking state resides in Redis and PostgreSQL so horizontal instances can be added behind a reverse proxy (with `@socket.io/redis-adapter` in future scope). |
| `NFR-SCAL-02` | Spatial Indexing | All PostGIS geometry/geography columns (`routes.geom`, `stops.location`, `telemetry_points.location`) must use `GIST` indexes; time-series queries use B-tree composite indexes `(bus_id, recorded_at DESC)`. |
| `NFR-SCAL-03` | Bounded Payloads | All list endpoints enforce pagination (`limit` max 100, default 20) and trip telemetry queries support downsampling/pagination to prevent unbounded memory growth. |
| `NFR-SCAL-04` | Redis Memory Hygiene | Device auth cache, idempotency keys, alert cooldown keys, and bus presence keys use explicit TTLs so Redis memory stays bounded over long simulation runs. |

---

## 3. Reliability, Consistency & Fault Tolerance

| ID | Category | Requirement |
| :--- | :--- | :--- |
| `NFR-REL-01` | Source of Truth | PostgreSQL is the authoritative system of record. Redis holds derived live state that can be rebuilt or reconciled if flushed or restarted. |
| `NFR-REL-02` | Atomic Heatmap State | H3 hex counter increments/decrements must execute inside a single Redis Lua script (`EVALSHA`), guaranteeing zero race conditions between concurrent telemetry requests or the offline sweeper. |
| `NFR-REL-03` | Counter Reconciliation | A periodic reconciliation job verifies `SUM(h3_counts) == COUNT(online_buses)` and repairs any discrepancy automatically. |
| `NFR-REL-04` | Idempotency | Retried GPS pings with identical `(deviceId, seq)` or `(deviceId, recordedAt)` return `200 OK` (with `status: "duplicate_ignored"`) and produce zero side effects. |
| `NFR-REL-05` | Graceful Degradation | If Socket.IO clients disconnect temporarily, reconnecting fetches a fresh snapshot from `/tracking/live` and `/heatmap/live` to eliminate missed deltas. |
| `NFR-REL-06` | Graceful Shutdown | Backend handles `SIGINT`/`SIGTERM`: stops accepting new HTTP requests, stops background timers/sweeper, flushes logger, closes Socket.IO, Prisma pool, and Redis connections cleanly. |

---

## 4. Security & Privacy

| ID | Category | Requirement |
| :--- | :--- | :--- |
| `NFR-SEC-01` | Authentication | User passwords hashed with **Argon2id** (or bcrypt cost ≥ 12). Device API keys hashed with **SHA-256 + server pepper** or HMAC before DB storage; plaintext keys never stored. |
| `NFR-SEC-02` | Authorization | Default-deny middleware on all `/api/v1/*` routes (except `/health`, `/auth/login`, `/auth/refresh`, `/telemetry/ingest`, `/docs`). Explicit RBAC role checks on every route. |
| `NFR-SEC-03` | Injection Prevention | 100% parameterized queries via Prisma ORM or `$queryRaw` tagged templates (`Prisma.sql`). Zero string-interpolated SQL. |
| `NFR-SEC-04` | Input Validation | Every request (`body`, `query`, `params`) validated by Zod schemas; unknown properties stripped (`strict()` or explicit projection). |
| `NFR-SEC-05` | Rate Limiting | Distinct rate limiters for auth endpoints (strict brute-force protection), general API endpoints, and device ingestion endpoints (keyed by `deviceId` + IP). |
| `NFR-SEC-06` | Transport & Headers | `helmet` security headers, strict CORS allowlist, disabled `X-Powered-By`, body size limits (`100kb` JSON max). |
| `NFR-SEC-07` | Secret Hygiene | Zero secrets in code, logs, audit metadata, or client bundles; `.env` remains gitignored and unexposed. |

---

## 5. Observability & Maintainability

| ID | Category | Requirement |
| :--- | :--- | :--- |
| `NFR-OBS-01` | Structured Logging | JSON structured logging (`pino`) with `timestamp`, `level`, `requestId` (correlation ID), `userId`/`deviceId`, `route`, `statusCode`, and `durationMs`. |
| `NFR-OBS-02` | Health Checks | `GET /api/v1/health` (liveness) and `GET /api/v1/health/ready` (verifies PostgreSQL `SELECT 1`, PostGIS `PostGIS_Version()`, and Redis `PING`). |
| `NFR-OBS-03` | Error Standardization | Uniform error envelope `{ error: { code, message, details?, requestId } }` with no stack traces leaked in production responses. |
| `NFR-MNT-01` | Modular Monolith & SOLID | Strict module boundaries (`auth`, `fleet`, `devices`, `routes`, `tracking`, `heatmap`, `alerts`, `trips`, `audit`), dependency injection via constructor/factory interfaces, and clear DTO separation. |
| `NFR-MNT-02` | Code Quality | TypeScript `strict: true` across backend, frontend, and simulator; ESLint + Prettier formatting; shared domain types. |

---

## 6. Compatibility & Accessibility

| ID | Category | Requirement |
| :--- | :--- | :--- |
| `NFR-UI-01` | Browser Support | Latest Chrome, Edge, and Firefox desktop browsers (1280×800 minimum control-room viewport, responsive down to tablet/mobile for read-only checks). |
| `NFR-UI-02` | Accessibility | WCAG AA contrast for dark/high-contrast operations UI, keyboard-navigable tables/drawers, semantic ARIA labels, and non-color-only status indicators (icons + text badges alongside color). |
| `NFR-UI-03` | Clock & Timezone | All API timestamps in UTC ISO-8601 (`Z`); UI displays local IST (`Asia/Kolkata`, UTC+05:30) with exact UTC tooltip for forensic precision. |
