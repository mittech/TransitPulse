# TransitPulse — Performance & Load Test Report

**Benchmark Script:** [`apps/api/scripts/load-test.ts`](../apps/api/scripts/load-test.ts)  
**Test Environment:** Isolated `transitpulse_test` (PostgreSQL 17 + PostGIS 3.5) and Redis DB `1` (`tp_load:`), in-process API server bound to `127.0.0.1:0`, active Socket.IO WebSocket observer measuring live push latency.  
**Command Executed:**
```powershell
npx tsx apps/api/scripts/load-test.ts --vehicles=20,100,500,1000 --ticks=2 --concurrency=64
```

---

## 1. Progressive Load Benchmark Results (Empirical Measurements)

| Vehicles | Ticks / Bus | Total Requests | Duration (s) | Throughput (RPS) | Avg API Latency (ms) | P95 Latency (ms) | P99 Latency (ms) | HTTP Error Rate | WS Samples | Avg WS Latency (ms) | P95 WS Latency (ms) | Redis Memory (`used_memory`) | PG Count Query (ms) | Outbox Pending / Failed | H3 Parity (`SUM(h3) / SCARD(online)`) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **20** | 2 | 40 | 0.44 | 90.3 | 193.46 | 280.02 | 289.17 | **0%** | 40 | 191.29 | 279.59 | 2.20M (+38,000 B) | 3.91 | 0 / 0 | **20 / 20 (exact)** |
| **100** | 2 | 200 | 1.10 | 181.6 | 299.59 | 470.71 | 487.68 | **0%** | 200 | 293.67 | 467.12 | 2.34M (+193,624 B) | 3.04 | 0 / 0 | **100 / 100 (exact)** |
| **500** | 2 | 1,000 | 4.22 | 236.7 | 262.00 | 360.83 | 390.00 | **0%** | 1,000 | 257.11 | 353.96 | 3.11M (+995,912 B) | 3.02 | 0 / 0 | **500 / 500 (exact)** |
| **1,000** | 2 | 2,000 | 7.95 | **251.5** | **250.58** | **340.81** | **373.63** | **0%** | 2,000 | **246.50** | **335.60** | 4.05M (+1,965,816 B) | 3.35 | 0 / 0 | **1,000 / 1,000 (exact)** |

### Observations From Measured Data
- **Cold Auth vs Warm Redis Device Cache:** At `20` vehicles, every bus executes its first `crypto.scrypt` key derivation (intentionally CPU-heavy to resist brute-force) before warming `tp:device:auth:{uid}` in Redis. At `500–1,000` vehicles with warm device caches, sustained API throughput reaches **251.5 RPS** (~`1,257` pings per 5s tick capacity on one process) with **0% errors**.
- **Redis Memory Efficiency:** Tracking `1,000` simultaneous online buses + H3 Resolution-8 cell counts consumed under **~1.97 MB** delta in Redis (`4.05M` total resident usage).
- **Zero Drift Under High Concurrency:** At all four load stages (`20`, `100`, `500`, `1,000`), `SCARD(online) === SUM(h3_counts)` matched 100% with zero backlog in `telemetry_outbox` (`outboxPending: 0`, `outboxFailed: 0`).
- **Node Heap & CPU:** Process heap peaked at `126.7 MB` at `1,000` vehicles (`16,640 ms` user+system CPU over 7.95s wall time across all bursts + Socket.IO broadcast fanout).

---

## 2. Backend & Frontend Performance Improvements Verified

### 2.1 Backend Optimizations
- **Eliminated `OfflineSweeper` N+1 Queries:** Replaced per-bus `prisma.bus.updateMany` and per-bus `redis.hmget` inside the offline transition loop with one Redis pipeline + one SQL `UPDATE buses WHERE id IN (...)` query.
- **Compliant-Ping DB Skip via Redis Marker (`alertActive`):** Compliant pings check Redis TTL marker before querying PostgreSQL for active alerts; `PATCH /routes/:id` immediately invalidates stale `deviceAuth` cache keys.
- **Database Index Support:** Index `idx_telemetry_points_recorded_at` backs 1-hour batch `TelemetryRetentionJob` purges (`TELEMETRY_RETENTION_DAYS=30`) without table scans; PostGIS `GIST` index accelerates `ST_Distance` corridor checks.

### 2.2 Frontend Bundle Splitting (`apps/web`)
| Artifact Metric | Before Optimization | After Optimization (`React.lazy` + `manualChunks`) |
|---|---:|---:|
| Main Entry JS Bundle | **539.00 kB** (`148.42 kB` gzip) | **81.07 kB** (`21.81 kB` gzip) — **85% reduction** |
| Route Chunks (`OverviewPage` .. `AuditLogsPage`) | Monolithic inside entry | On-demand `6.77 kB` – `16.78 kB` per view |
| Vendor Chunks (`vendor-leaflet`, `vendor-react`, `vendor-socket`, `vendor-icons`) | Unsplit | Long-cache split (`27.27 kB` – `149.58 kB`) |
| Vite >500 kB Warning | Present | **Eliminated (0 warnings)** |
