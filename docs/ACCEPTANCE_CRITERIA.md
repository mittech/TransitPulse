# TransitPulse — Acceptance Criteria

> **Assessment Definition of Done:** Every `[MVP]` criterion below must be demonstrably satisfied via live simulator execution, UI inspection, and passing automated Vitest + Supertest results before final sign-off.

---

## 1. Infrastructure & Environment Integrity

- [ ] Existing `docker-compose.yml`, `.env` (`POSTGRES_PASSWORD`), and Docker volumes remain intact and unreset.
- [ ] Zero secrets committed to Git or logged to console/audit metadata.
- [ ] `GET /api/v1/health/ready` returns `200 OK` confirming PostgreSQL 17, PostGIS 3.5.2, and Redis 7.4 connectivity.

---

## 2. Domain Seed & Simulation Labeling

- [ ] Database seeds cleanly and idempotently with **5 synthetic Ahmedabad routes** (`TP-101`..`TP-105`), ordered stops, **20 simulated buses**, **20 GPS devices**, and 3 RBAC demo users.
- [ ] UI header, map legend, and API `meta.simulated` flags clearly state **Simulated Demo Data — Ahmedabad** with zero real-authority claims.
- [ ] GPS simulator streams telemetry for all 20 buses every **5 seconds**.

---

## 3. GPS Ingestion, Ordering & Resilience

- [ ] Unauthenticated, invalid-key, revoked-device, or unbound-device `POST /api/v1/telemetry/ingest` requests are rejected (`401`/`403`/`409`).
- [ ] Invalid coordinates, speeds, or out-of-window timestamps are rejected with `400 VALIDATION_ERROR` and structured details.
- [ ] Duplicate GPS pings (matching `deviceId + seq` or `deviceId + recordedAt`) return `duplicate_ignored` and do not create duplicate DB rows or inflate H3 counters.
- [ ] Out-of-order pings (`recordedAt < live.lastRecordedAt`) are stored in `telemetry_points` (`is_out_of_order = true`) and **never overwrite** newer Redis live coordinates, speed, or H3 cell.
- [ ] Disconnecting a simulated bus for `> 20s` triggers automatic `OFFLINE` transition, removes the bus from `tp:buses:online`, decrements its H3 hex count, and emits `bus:offline` over Socket.IO. Reconnecting emits `bus:online` and restores H3 density.

---

## 4. H3 Bus Density Heatmap

- [ ] Bus movement across H3 Resolution 8 cells atomically decrements the prior cell (`HDEL` when 0) and increments the new cell via Redis Lua.
- [ ] Under concurrent telemetry bursts and offline expirations, `SUM(tp:h3:res8:counts) === SCARD(tp:buses:online)`.
- [ ] Reconciler repairs artificial counter drift on schedule and via `POST /api/v1/heatmap/reconcile`.
- [ ] Leaflet map renders toggleable H3 hex polygons with live bus count tooltips.

---

## 5. Spatial Alerts & Trip History

- [ ] Exceeding route speed limit generates an `OVERSPEED` alert respecting the 60s per-bus cooldown.
- [ ] Deviating beyond `150 m` (PostGIS `ST_Distance(::geography)`) from the assigned route `LineString` generates a `ROUTE_DEVIATION` alert with measured distance in meters.
- [ ] Alerts broadcast immediately via Socket.IO (`alert:created`) and can be acknowledged/resolved by `ADMIN` and `OPERATOR`.
- [ ] Trip history renders planned route polyline vs. chronological GPS breadcrumbs from PostgreSQL.

---

## 6. Security, RBAC, Audit & API Docs

- [ ] Refresh token rotation invalidates the token family if a rotated token is reused.
- [ ] RBAC matrix strictly enforced (`VIEWER` cannot mutate buses/alerts or view audit logs; `OPERATOR` cannot provision/rotate device keys or view audit logs; `ADMIN` has full access).
- [ ] Rate limiting returns `429` when thresholds are exceeded on login and ingestion endpoints.
- [ ] All SQL/PostGIS queries are parameterized (zero string interpolation).
- [ ] Auth events, mutations, and device key rotations appear in `GET /api/v1/audit-logs` (`ADMIN` only) with secrets stripped.
- [ ] Swagger UI is accessible and accurate at `/api/docs`.

---

## 7. Automated Testing & UI Polish

- [ ] `npm test` (Vitest + Supertest) passes with zero skipped critical assertions covering ingestion, Lua atomicity, PostGIS alerts, RBAC, and Socket.IO.
- [ ] Control-room UI renders cleanly without horizontal overflow, displays real-time telemetry updates smoothly, and handles WebSocket reconnects gracefully.
