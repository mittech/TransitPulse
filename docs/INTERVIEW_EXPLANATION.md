# TransitPulse — Technical Interview Explanation Guide

Use this guide to explain TransitPulse's architecture, engineering trade-offs, security decisions, and code paths clearly in a senior developer interview.

---

## 1. 60-Second Architecture Pitch

"TransitPulse is a real-time fleet intelligence platform built as a **TypeScript Modular Monolith** on Node 22 + Express, backed by **PostgreSQL 17 + PostGIS 3.5** as the authoritative system of record and **Redis 7.4 + Lua** for low-latency derived state and Uber **H3 Res-8** spatial density aggregation. I chose a Modular Monolith over microservices so all domain modules share strongly typed Zod contracts (`@transitpulse/shared`) and ACID transactions while still separating ingestion, spatial alerting, heatmap aggregation, and Socket.IO realtime fanout into cleanly isolated services."

---

## 2. Core Engineering Decisions & Trade-Offs

### Why PostgreSQL Transactional Outbox instead of Kafka or BullMQ?
- **Problem:** If a ping commits to PostgreSQL and then Redis fails, storing `dedupKey` in Redis before the DB insert or returning `duplicate_ignored` on client retry leaves Redis live state and H3 heatmaps permanently stale.
- **Why not BullMQ / Redis Streams?** Because both live inside Redis — if Redis goes down, queuing into Redis fails at the exact same moment as live state!
- **Why not Kafka?** Running Kafka brokers + KRaft for a 20–1,000 bus Modular Monolith adds heavy infrastructure complexity when PostgreSQL is already the primary ACID store.
- **Solution (`telemetry_outbox` CTE + `TelemetryOutboxWorker`):** One PostgreSQL CTE inserts `telemetry_points` and `telemetry_outbox` atomically (`PROCESSING`). If Redis succeeds, an atomic SQL transaction marks `outbox = 'PROCESSED'` alongside bus/trip updates (`trip.distance_meters` never double-counts). If Redis fails, the API responds `HTTP 202 persisted_pending_recovery`, deletes the Redis fast-dedup key, and either the next device retry OR `TelemetryOutboxWorker` (`FOR UPDATE SKIP LOCKED` + exponential backoff up to 60s) finishes promoting Redis safely.

### Why Lua (`EVALSHA`) for Both Live Tracking and Heatmap Reconciliation?
- Checking `lastRecordedAt` in TypeScript (`HMGET`) and then writing (`EVAL`) creates a TOCTOU race condition under concurrent requests for the same bus.
- Moving monotonic `(lastRecordedAt, seq)` comparison *inside* `update_bus_live_and_h3.lua` guarantees an older ping can never overwrite a newer position or double-count H3 hexagons (`{-1}` signal triggers `out_of_order_archived`).
- Similarly, running `reconcile_heatmap.lua` inside Redis rather than reading `SMEMBERS` into Node and sending `DEL + HSET` ensures periodic reconciliation can never clobber concurrent bus moves (`exactH3 = 1000/1000` under load).

### Why `safeDom.ts` + `safePlainText` for XSS Instead of Regex Escaping Alone?
- Regex escaping inside HTML template strings is fragile across attribute vs body vs style contexts (`L.divIcon`, `bindTooltip`, `bindPopup`).
- Constructing actual `HTMLElement` / `SVGElementNS` nodes in `apps/web/src/utils/safeDom.ts` with `.textContent` eliminates HTML parsing at the sink by construction, paired with input rejection of `<`/`>` via `safePlainText()` in Zod (`packages/shared`).

### How WebSocket Auth Enforces Expiry & Revocation
- A handshake-only `io.use()` check leaks live telemetry after JWT `exp` or logout.
- `realtime.ts` pins `HS256`, verifies Redis `revokedJti`, schedules a per-socket `exp` timer (plus periodic sweep), emits `auth:expired` on expiry, disconnects sockets on logout (`disconnectJti`) or user deactivation (`disconnectUser`), validates room IDs against DB + UUID format, and restricts `subscribe:admin` to `ADMIN`. On the React client, `TransitContext.tsx` silently refreshes 45s prior to `exp` and sends `auth:refresh`.

---

## 3. Lifecycle of One GPS Ping (Simulator -> Live Dashboard)

1. **Simulator (`apps/simulator/src/runner.ts`):** `runTick()` advances bus position cleanly via `advanceBusAlongRoute()` & `interpolateOnRoute()` (no teleportation at route endpoints) and calls `sendTelemetry()` with exponential backoff retry on transient errors (`5xx`/network).
2. **Gateway & Device Auth (`tracking.router.ts`, `rate-limit.ts`, `auth.ts`):** Request passes IP limiter (`ingestLimiter` 600/min, `passOnStoreError: true`), then `createDeviceAuthMiddleware` validates `X-Device-Id` + `X-Device-Key` via Redis hash cache (`tp:device:auth:{uid}`, scrypt verification + PG fallback), followed by authenticated-device quota (`ingestDeviceLimiter` 120/min keyed by verified `deviceId`).
3. **Validation & Deduplication (`TrackingService.ingest`):** Validates timestamps (+30s future / -30d retention), attempts atomic `SET NX EX 300` fast-dedup in Redis (falling back to PG unique constraint if Redis is down), and reads prior point via `readPreviousLiveContext()` (Redis live hash or PG fallback).
4. **Speed & Gap Guard + Atomic Persistence:** `evaluateValidatedSegmentDistance()` rejects teleport jumps (`> 2000m`, `> 130 km/h`, `> 120s` gap) from `distance_meters` while archiving the point. `insertPointWithOutbox()` runs a single PostgreSQL CTE inserting `telemetry_points` + `telemetry_outbox` (`ON CONFLICT DO NOTHING` triggers outbox recovery check if un-processed).
5. **Redis Atomic Lua Promotion & Relational Completion:** `promoteLiveState()` calls `update_bus_live_and_h3.lua` (updates `tp:bus:live:{id}`, sets 20s `tp:bus:ttl:{id}`, adds to `tp:buses:online`, updates `tp:h3:res8:counts`). Next, `updateRelationalAndMarkOutboxProcessed()` runs inside a Prisma transaction updating `outbox = 'PROCESSED'`, `buses`, `gps_devices`, and `trips` atomically.
6. **Spatial Alerts (`AlertEngineService`):** Checks overspeed (`speedKmh > route.maxSpeedKmh`) and PostGIS corridor deviation (`ST_Distance(point::geography, route.geom::geography) > deviationThresholdMeters`), grouping repeats into active incidents and auto-resolving after 2 consecutive compliant pings.
7. **Real-Time Push & Safe UI Render:** `publishRealtime()` emits `bus:telemetry`, `bus:online`, and `heatmap:update` over `/realtime` (`Socket.IO`). `TransitContext` merges deltas into state, and `LiveMapCanvas.tsx` updates Leaflet markers via `safeDom.ts`.

---

## 4. Likely Senior Interview Questions & Concise Answers

- **Q: Is TransitPulse "exactly-once"?**  
  *A: "Delivery over HTTP/networks is at-least-once (devices retry on timeout/5xx). What we guarantee is **idempotent storage and at-most-once state accumulation**: PostgreSQL `UNIQUE (device_id, recorded_at)` + outbox `status <> 'PROCESSED'` transactional guard ensure trip distances and H3 counts are applied at most once per unique timestamp."*
- **Q: What happens if PostgreSQL is reachable while Redis is completely dead for 2 minutes?**  
  *A: "Rate limiters fail open (`passOnStoreError`), `deviceAuth` falls back to Prisma, `readPreviousLiveContext` falls back to `telemetry_points`, telemetry commits to `telemetry_points` + `telemetry_outbox` (`PENDING`), the API returns HTTP `202 persisted_pending_recovery`, and as soon as Redis returns, `TelemetryOutboxWorker` drains the backlog atomically while Lua monotonic timestamp checks preserve chronological accuracy."*
- **Q: How did you prevent integration tests from wiping dev/prod data?**  
  *A: "`test-db-guard.ts` refuses missing or non-`*_test` database URLs, checks Redis DB `>= 1`, executes `SELECT current_database()` before truncation, and `runSeed()` accepts `{ writeSimulatorKeysFile: false }` so local simulator keys are never overwritten."*
