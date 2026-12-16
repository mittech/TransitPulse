# TransitPulse — Real-Time Transit Intelligence Platform

> **Simulation Notice:** TransitPulse uses **100% synthetic, simulated demonstration data** representing fictional bus routes across Ahmedabad (`TP-101` through `TP-105`, `BUS-TP-001` through `BUS-TP-020`). This project has **no affiliation with any real transport authority**.

---

## Architecture Overview

- **Backend (`apps/api`):** Node.js 22 + Express + TypeScript Modular Monolith, Prisma + PostGIS 3.5.2 (geodetic spatial queries), Redis 7.4 + atomic Lua scripts (`EVALSHA`), Uber `h3-js` Resolution 8 density aggregation, Socket.IO `/realtime` fanout, Zod validation, JWT + rotating refresh tokens, RBAC (`ADMIN`, `OPERATOR`, `VIEWER`), velocity-guarded trip distance accumulation, incident grouping + hysteresis auto-recovery alerts, rate limiting, audit logging, and Swagger/OpenAPI (`/api/docs`).
- **Frontend (`apps/web`):** React 18 + TypeScript + Vite + Tailwind CSS + Leaflet + OpenStreetMap + Socket.IO client control-room console with H3 density overlay, real stored-telemetry trends, gap-aware trip replay, and confirmation dialogs.
- **Simulator (`apps/simulator`):** 20 simulated GPS devices streaming every 5 seconds along 5 synthetic Ahmedabad corridors with single-instance lock, restart state persistence (`.simulator-state.json`), accurate per-tick outcome accounting, and optional fault injection (`--faults`).
- **Shared (`packages/shared`):** Shared TypeScript contracts, Zod schemas, Socket.IO constants, and synthetic Ahmedabad corridor definitions.

---

## Running Locally

1. Ensure the existing PostgreSQL (`127.0.0.1:5432`) and Redis (`127.0.0.1:6379`) containers are running.
2. Start the API server:
   ```bash
   npm run dev:api
   ```
3. Start the 20-bus GPS simulator (with optional `--faults` to trigger overspeed, route deviation, duplicate, out-of-order, and offline recovery scenarios):
   ```bash
   npm run dev:sim -- --faults
   ```
4. Start the React control-room UI:
   ```bash
   npm run dev:web
   ```
5. Open `http://localhost:5173` (API Swagger docs at `http://localhost:4000/api/docs`).

### Demo Accounts (Seeded)
- **Admin:** `admin@transitpulse.local` / `Admin@Transit2026!`
- **Operator:** `operator@transitpulse.local` / `Operator@Transit2026!`
- **Viewer:** `viewer@transitpulse.local` / `Viewer@Transit2026!`

---

## Verification

- **Build all workspaces:** `npm run build`
- **Run Vitest + Supertest suite (isolated `transitpulse_test` DB + Redis DB 1):** `npm test`
- **Documentation:** See [`docs/`](docs/) for PRD, architecture, PostGIS schema, security threat model, H3 Lua design, UI/UX spec, roadmap, and acceptance criteria.
