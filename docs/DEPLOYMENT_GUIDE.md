# TransitPulse — Deployment & Scaling Guide

## 1. Local & Windows Development Deployment

### System Prerequisites
- Windows 11 (PowerShell 5.1+ or pwsh), Node.js `>= 22.0.0`, Git, Docker Desktop.

### Bootstrapping Steps
1. Copy `.env.example` to `.env` and populate secrets (`POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `DEVICE_KEY_PEPPER`, minimum 32 characters for auth/pepper secrets).
2. Start stateful infrastructure on loopback ports (`127.0.0.1:5432` & `127.0.0.1:6379`):
   ```powershell
   docker compose up -d
   ```
3. Install, generate Prisma client, build packages, migrate, and seed:
   ```powershell
   npm ci
   npm run db:generate --workspace=@transitpulse/api
   npm run build
   npm run db:migrate
   npm run db:seed
   ```
4. Launch services in parallel terminals:
   - `npm run dev:api`
   - `npm run dev:sim -- --faults`
   - `npm run dev:web`

### Provisioning `transitpulse_test` (Isolated QA / Load Environment)
```powershell
docker exec -it transitpulse-postgres psql -U transitpulse_admin -d transitpulse -c "CREATE DATABASE transitpulse_test;"
$env:DATABASE_URL="postgresql://transitpulse_admin:<POSTGRES_PASSWORD>@127.0.0.1:5432/transitpulse_test?schema=public"
npm run db:migrate
```
Never share `DATABASE_URL` and `TEST_DATABASE_URL`; `test-db-guard.ts` aborts tests if `TEST_DATABASE_URL` is missing or points to a non-`*_test` database.

---

## 2. Production Docker Configuration

### Security Hardening Verified
- **Network Binding:** Both `docker-compose.yml` and `docker-compose.prod.yml` bind PostgreSQL (`5432`) and Redis (`6379`) strictly to `127.0.0.1`, preventing public internet exposure.
- **Persistent Volumes & Healthchecks:** Named volumes (`postgres_data`, `redis_data`) use `restart: unless-stopped` and interval healthchecks (`pg_isready`, `redis-cli ping`); `api` service uses `condition: service_healthy`.
- **Non-Root Container (`apps/api/Dockerfile`):** Multi-stage build on `node:22-alpine` compiles `@transitpulse/shared` and `@transitpulse/api`, copies `dist/infrastructure/lua` & `prisma/`, and runs as unprivileged `USER node` with an HTTP `/api/v1/health/ready` `HEALTHCHECK`.

### Starting Production Compose
Supply production secrets (`POSTGRES_PASSWORD`, `CORS_ORIGIN`, `TRUST_PROXY`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `DEVICE_KEY_PEPPER`), run database migrations, and build/launch:
```bash
docker compose -f docker-compose.prod.yml up -d --build
```

---

## 3. Reverse Proxy & Production Checklist

- **`TRUST_PROXY`:** Set `TRUST_PROXY=1` (or exact proxy hop count/subnet) when deployed behind Nginx, Cloudflare, or AWS ALB so `req.ip` and rate limiters see real client IPs instead of the proxy address. Leave `false` in direct local dev.
- **`CORS_ORIGIN`:** Restrict to exact origin(s), e.g. `https://ops.example.com`.
- **Cookie Security:** `auth.router.ts` automatically sets `secure: NODE_ENV === 'production'` on `httpOnly` `tp_refresh_token` cookies (`sameSite: 'lax'`). Serve over HTTPS in production.
- **Data Retention:** `TelemetryRetentionJob` purges `telemetry_points` older than `TELEMETRY_RETENTION_DAYS` (default `30`) in bounded batches using `idx_telemetry_points_recorded_at` so tables stay flat without long locks.
- **Health Probes:** Point load balancers at `/api/v1/health/ready` (verifies both `SELECT 1` on PostGIS and `PING` on Redis).

---

## 4. Horizontal Scaling Roadmap

Currently, one Node.js API process handles 20–1,000 vehicles cleanly (`251.5 RPS`, `0%` errors in local benchmark). To scale across multiple API pods cleanly:
1. **Socket.IO Fanout:** Attach `@socket.io/redis-adapter` inside `createRealtimeHub()` (`apps/api/src/infrastructure/realtime.ts`) so telemetry events published on Pod A broadcast to WebSocket clients connected to Pod B.
2. **Background Singleton Leaders or Advisory Locks:**
   - `TelemetryOutboxWorker` already uses PostgreSQL `FOR UPDATE SKIP LOCKED`, making multiple instances **horizontally safe today**.
   - Wrap `OfflineSweeper` and `TelemetryRetentionJob` with a Redis distributed lease (`SET NX EX`) so only one replica runs periodic sweeps per cycle.
3. **Time-Series Partitioning:** Partition `telemetry_points` monthly by `recorded_at` (PostgreSQL native declarative partitioning or TimescaleDB) so 30-day retention drops whole partitions cleanly via metadata instead of row-level `DELETE`.
