# TransitPulse — Final Submission & Live Demo Checklist

**Assessment:** Katch Mobility — Senior Developer Technical Assessment  
**Target Repository:** `C:\Projects\TransitPulse`  

---

## 1. Pre-Submission Repository Hygiene (Mandatory Before Sending)

- [ ] **Create Initial Git Commit (`CONF-01`):**
  - Run `git status` and confirm `.env`, `.simulator-keys.json`, `.simulator-state.json`, `.simulator.lock`, and `node_modules/` are **excluded**.
  - Stage and commit tracked files (`git add . && git commit -m "feat: TransitPulse real-time transit intelligence MVP"`).
- [ ] **Resolve Bundle Demo Credential Exposure (`CONF-02`):**
  - Gate `DEMO_ACCOUNTS` quick-fill passwords in `apps/web/src/components/LoginView.tsx` behind `import.meta.env.VITE_ENABLE_DEMO_QUICKFILL === 'true'` (or remove hardcoded `ADMIN` passwords from client source and keep credentials in `README.md`).
- [ ] **Verify `.env.example` Completeness:**
  - Confirm `.env.example` documents every required variable in `apps/api/src/config/env.ts` with placeholder values only (zero real passwords or generated secrets).
- [ ] **Review Remaining Audit Items Before Final Interview:**
  - `CONF-02`: Gate `DEMO_ACCOUNTS` quick-fill passwords behind `VITE_ENABLE_DEMO_QUICKFILL === 'true'` if deploying outside assessment.
  - `CONF-03` / `CONF-04` / `CONF-07` / `CONF-08`: Socket.IO active-status check + route-update device cache eviction + playback edge-case refinements.
  - *(Completed since initial audit: `CONF-05` retired bus Redis/H3 eviction, `CONF-06` in-place H3 polygon updates, `CONF-11` `TRUST_PROXY`, `RISK-01` atomic Lua out-of-order check, `RISK-02` dedup rollback, atomic refresh rotation, cookie-only refresh token, telemetry retention job, and `BUG-001`–`BUG-015` QA fixes.)*

---

## 2. Clean Build & Automated Verification Commands

Run from `C:\Projects\TransitPulse`:

1. **Build all workspaces:**
   ```bash
   npm run build
   ```
   Expected: `@transitpulse/shared`, `@transitpulse/api`, `@transitpulse/web`, and `@transitpulse/simulator` exit `0`.

2. **Run Vitest + Supertest suite (against isolated `transitpulse_test` DB & Redis DB `1`):**
   ```bash
   npm test
   ```
   Expected: `6 passed (6)` test files, `19 passed (19)` tests.

3. **Run Playwright E2E suite (with API, simulator, and web app running):**
   ```bash
   npm run test:e2e
   npm run test:e2e:smoke -- --workers=1
   ```
   Expected: `115 passed, 4 skipped` (cross-browser full suite) and `65 passed` (sequential smoke gate).

4. **Verify database & Redis readiness:**
   ```powershell
   Invoke-RestMethod http://127.0.0.1:4000/api/v1/health/ready
   ```
   Expected: `status: "ready"`, `postgres: "ok"`, `postgis: "3.5 ..."`, `redis: "ok"`.

---

## 3. Live Demonstration Startup & 6-Minute Walkthrough Script

### Startup (3 Terminals)
```bash
# Terminal 1 — API + Socket.IO + Offline Sweeper
npm run dev:api

# Terminal 2 — 20 Simulated Ahmedabad Buses (5s cadence + fault injection)
npm run dev:sim -- --faults

# Terminal 3 — React + Vite Control Room
npm run dev:web
```

### Interview Demo Flow
1. **Architecture & Swagger (`/api/docs`, 60s):**
   - Highlight Modular Monolith boundaries, PostgreSQL/PostGIS authoritative store vs. Redis derived state, and OpenAPI docs at `http://localhost:4000/api/docs`.
2. **Sign-In & RBAC (`http://localhost:5173`, 45s):**
   - Sign in as `ADMIN`, point out the explicit **SIMULATED DEMO DATA · AHMEDABAD CORRIDOR** banner, `WS: CONNECTED` pill, and live `20/20 ONLINE` counter.
3. **Live Tracking & H3 Density Heatmap (`Live Tracking`, 90s):**
   - Show 20 buses moving along 5 synthetic Ahmedabad corridors every 5s.
   - Highlight H3 Resolution 8 hexagons, density legend, centered cell counts, and click a hexagon to inspect occupied vehicles.
   - Click a bus (`BUS-TP-003` or `BUS-TP-007`) to open the Vehicle Telemetry Drawer, toggle `Follow`, and show live speed/H3/coordinates.
4. **Fault Injection, Offline Recovery & Spatial Incidents (`Simulator Logs` + `Alerts` + `Overview`, 90s):**
   - Point out `BUS-TP-019` 25s signal drop in simulator logs (`skippedOffline=1`), watch it drop to `19/20 ONLINE` and decrement its H3 hex, then recover cleanly.
   - Show `OVERSPEED` (`BUS-TP-003`) and PostGIS `ST_Distance` `ROUTE_DEVIATION` (`BUS-TP-007`) grouped into single incidents with `×Occurrences` and 2-ping auto-recovery (`AUTO` badge) or manual Acknowledge/Resolve.
   - Switch to **Overview** to show 100% consistent counts and real PostgreSQL 5-minute speed/alert trends.
5. **Trip History, Device Security & Audit Logs (`Trips`, `GPS Devices`, `Audit Logs`, 60s):**
   - Open **Trip History**: show planned PostGIS corridor vs. actual breadcrumb trail + replay scrubber.
   - Open **GPS Devices**: show masked key prefixes (`tp_dev_...••••`) and confirmation dialog for one-time key rotation.
   - Open **Audit Logs**: verify secret redaction and show `AUTH_LOGIN_FAILED` safely attributed to `anonymous / ANONYMOUS`.

---

## 4. Known Caveats to Disclose Transparently in Interview

- **Synthetic Data Only:** All routes (`TP-101`–`TP-105`), buses (`BUS-TP-001`–`020`), and plates are fictional Ahmedabad simulation data with zero real municipal authority integration.
- **Browser Automation Status:** Cross-browser headless and mobile Playwright E2E + `@axe-core/playwright` verification is now automated and green (`115 passed, 4 intentional cross-browser RL skips` on `npm run test:e2e`; `65 passed` on sequential `@smoke`).
- **Scale-Out Path:** Current deployment is a single-node modular monolith; scaling beyond single-host requires `@socket.io/redis-adapter`, PostgreSQL range partitioning on `telemetry_points(recorded_at)`, and moving the `tripId` lookup into Redis cache.
