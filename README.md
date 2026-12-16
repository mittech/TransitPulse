# TransitPulse — Real-Time Transit Intelligence Platform

> **Simulation Notice:** TransitPulse uses **100% synthetic, simulated demonstration data** representing fictional bus routes across Ahmedabad (`TP-101` through `TP-105`, `BUS-TP-001` through `BUS-TP-020`). This project has **no affiliation with any real transport authority**.

---

## Architecture Overview

- **Backend (`apps/api`):** Node.js 22 + Express + TypeScript Modular Monolith, Prisma + PostGIS 3.5.2 (geodetic spatial queries), Redis 7.4 + atomic Lua scripts (`EVALSHA`), Uber `h3-js` Resolution 8 density aggregation, Socket.IO `/realtime` fanout, Zod validation, JWT (`HS256`) + atomic rotating `httpOnly` refresh tokens, RBAC (`ADMIN`, `OPERATOR`, `VIEWER`), velocity-guarded trip distance accumulation, incident grouping + hysteresis auto-recovery alerts, hourly `telemetry_points` retention purge, multi-tier rate limiting, audit logging, and Swagger/OpenAPI (`/api/docs`).
- **Frontend (`apps/web`):** React 18 + TypeScript + Vite + Tailwind CSS + Leaflet + OpenStreetMap + Socket.IO client control-room console with H3 density overlay, real stored-telemetry trends, gap-aware trip replay, and confirmation dialogs.
- **Simulator (`apps/simulator`):** 20 simulated GPS devices streaming every 5 seconds along 5 synthetic Ahmedabad corridors with single-instance lock, restart state persistence (`.simulator-state.json`), accurate per-tick outcome accounting, and optional fault injection (`--faults`).
- **Shared (`packages/shared`):** Shared TypeScript contracts, Zod schemas, Socket.IO constants, and synthetic Ahmedabad corridor definitions.

---

## Running Locally

1. **Create your environment file** and replace `POSTGRES_PASSWORD`, `DATABASE_URL`, `TEST_DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `DEVICE_KEY_PEPPER`:
   ```bash
   cp .env.example .env
   ```
   *(PowerShell: `Copy-Item .env.example .env`)*
2. **Start PostgreSQL (PostGIS 3.5) and Redis 7.4** via Docker Compose (uses `POSTGRES_PASSWORD` from `.env`):
   ```bash
   docker compose up -d
   ```
3. **Install dependencies and build shared contracts:**
   ```bash
   npm install
   ```
4. **Apply database migrations and seed synthetic Ahmedabad data** (load `.env` into your shell if Prisma CLI runs inside `apps/api`):
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
5. **Start the backend API, GPS simulator, and frontend control room** in three terminals:
   ```bash
   npm run dev:api
   ```
   ```bash
   npm run dev:sim -- --faults
   ```
   ```bash
   npm run dev:web
   ```
6. Open `http://localhost:5173` (interactive Swagger docs at `http://localhost:4000/api/docs`).

### Test Database Setup (`transitpulse_test`)
Integration tests (`npm test`) use `TEST_DATABASE_URL` (`transitpulse_test`) and `TEST_REDIS_URL` (Redis DB `1`) so development data is never overwritten:
```bash
docker exec -it transitpulse-postgres psql -U transitpulse_admin -d transitpulse -c "CREATE DATABASE transitpulse_test;"
DATABASE_URL="postgresql://transitpulse_admin:<POSTGRES_PASSWORD>@127.0.0.1:5432/transitpulse_test?schema=public" npm run db:migrate
```

### Demo Accounts (Seeded)
- **Admin:** `admin@transitpulse.local` / `Admin@Transit2026!`
- **Operator:** `operator@transitpulse.local` / `Operator@Transit2026!`
- **Viewer:** `viewer@transitpulse.local` / `Viewer@Transit2026!`

---

## Verification

- **Lint & format checks:** `npm run lint` and `npm run format:check`
- **Build all workspaces:** `npm run build`
- **Run Vitest + Supertest suite (isolated `transitpulse_test` DB + Redis DB 1):** `npm test`
- **Run API suite with coverage (`apps/api/coverage`):** `npm run test:coverage`
- **Run Playwright E2E & Accessibility suite (with API, simulator, and web app running):**
  - Full cross-browser suite (`chromium`, `firefox`, `webkit`, `mobile-chrome`, `tablet`): `npm run test:e2e`
  - Sequential `@smoke` gate: `npm run test:e2e:smoke -- --workers=1`
- **CI Workflows:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (build + Vitest) and [`.github/workflows/e2e.yml`](.github/workflows/e2e.yml) (Playwright E2E).
- **Documentation:** See [`docs/`](docs/) for PRD, architecture, PostGIS schema, security threat model, H3 Lua design, UI/UX spec, roadmap, QA reports, and acceptance criteria.

---

## Known Limitations

- **Single API Instance:** Socket.IO runs in-process without `@socket.io/redis-adapter`, so multi-instance horizontal scaling is not yet enabled.
- **No Message Queue:** Telemetry ingestion writes synchronously to PostgreSQL and Redis without an intermediate broker (Kafka/BullMQ).
- **Simulated Data Only:** All 5 Ahmedabad corridors (`TP-101`–`TP-105`), 20 buses, and GPS devices are synthetic demonstration data with no real hardware or municipal integration.
