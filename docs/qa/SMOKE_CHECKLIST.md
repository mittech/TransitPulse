# TransitPulse — Release Smoke Checklist (Top 15 Critical Gates)

All 15 checks below **must pass** before any demo, interview walkthrough, or release build.

| Smoke # | Mapped TC | Check Description | Target Area |
| :--- | :--- | :--- | :--- |
| 1 | `TC-082` | Health readiness (`GET /api/v1/health/ready`) reports `ready` for PostgreSQL/PostGIS + Redis, and Swagger (`/api/docs`) loads | Infrastructure |
| 2 | `TC-001` | Admin sign-in succeeds with `admin@transitpulse.local` and sets `httpOnly` `tp_refresh_token` cookie (never exposed in JSON) | Auth |
| 3 | `TC-004` | Invalid credentials return `401` and log `AUTH_LOGIN_FAILED` under `ANONYMOUS` actor without leaking user existence | Auth / Security |
| 4 | `TC-011` | Refresh token reuse (`TOKEN_REUSE_DETECTED`) revokes the entire session family and blocks subsequent refreshes | Auth / Security |
| 5 | `TC-099` | Browser page reload restores authenticated user session seamlessly via `httpOnly` refresh cookie | Auth / UX |
| 6 | `TC-013`, `TC-015` | RBAC strictly enforces `VIEWER` read-only access (Audit Logs blocked `403`, fleet/device/alert write APIs return `403`) | RBAC |
| 7 | `TC-023`, `TC-026` | Overview KPI totals load real metrics and match Online bus counts across Header, Live Tracking, Fleet, and Routes | Consistency |
| 8 | `TC-029`, `TC-030` | Live Tracking map displays all 20 simulated buses moving smoothly on 5s updates via Socket.IO without reload | Realtime / Map |
| 9 | `TC-033`, `TC-034` | Clicking a bus opens the Telemetry Drawer; H3 Res-8 heatmap cells toggle visibly with accurate density popups | Live Tracking / H3 |
| 10 | `TC-035`, `TC-036` | Simulator 25s signal drop marks bus `OFFLINE` after `20s` TTL (removes from H3 count) and restores `ONLINE` on next ping | Offline Lifecycle |
| 11 | `TC-037` | Toggling `Dark` / `OSM` on Live Tracking switches map appearance without breaking Leaflet tiles or pan/zoom | Live Tracking / UI |
| 12 | `TC-041`, `TC-044` | Fleet create bus succeeds (`201`), and Admin bus retirement prompts confirmation and transitions bus to `RETIRED` | Fleet |
| 13 | `TC-048`, `TC-049` | GPS device provisioning reveals raw API key once; key rotation immediately invalidates old key on ingest (`401`) | Devices / Security |
| 14 | `TC-063`, `TC-066` | Trip History replay plays/pauses/seeks smoothly and excludes unrealistic GPS teleportation jumps from `distanceMeters` | Trips / Geospatial |
| 15 | `TC-069`, `TC-071`, `TC-073` | `--faults` overspeed & route deviation alerts arrive in real time, group occurrences, acknowledge cleanly, and auto-resolve after 2 compliant pings | Alerts / PostGIS |
