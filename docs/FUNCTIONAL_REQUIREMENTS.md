# TransitPulse — Functional Requirements

> **Simulation Notice:** All functional workflows operate on **synthetic, simulated Ahmedabad transit data** unless real hardware is explicitly integrated in future scope. Every UI screen and API metadata payload must reflect its simulated demonstration status.

---

## 1. Requirement Classification Legend

- **[MVP]** — Mandatory for 2-day delivery.
- **[ADV]** — Advanced stretch goal if Day 2 schedule permits.
- **[FUT]** — Future scope (out of scope for Phase 2 implementation).

---

## 2. Authentication, Authorization & User Management (`FR-AUTH`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-AUTH-01` | [MVP] | Users authenticate via `POST /api/v1/auth/login` using email and password, receiving a short-lived JWT access token and a refresh token. |
| `FR-AUTH-02` | [MVP] | Users can refresh expired access tokens via `POST /api/v1/auth/refresh` using refresh token rotation; reused/revoked refresh tokens invalidate the token family. |
| `FR-AUTH-03` | [MVP] | Users can log out via `POST /api/v1/auth/logout`, revoking their active refresh token session and recording an audit log entry. |
| `FR-AUTH-04` | [MVP] | System enforces three RBAC roles: `ADMIN`, `OPERATOR`, and `VIEWER` across all REST endpoints and Socket.IO subscriptions. |
| `FR-AUTH-05` | [MVP] | Authenticated users can retrieve their own profile and role via `GET /api/v1/auth/me`. |
| `FR-AUTH-06` | [ADV] | `ADMIN` can list, create, update role, and activate/deactivate portal users via `/api/v1/users`. |
| `FR-AUTH-07` | [FUT] | OIDC/SAML enterprise single sign-on and MFA enforcement. |

---

## 3. Overview Dashboard (`FR-DASH`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-DASH-01` | [MVP] | Display live fleet KPI summary: Total Buses, Online Buses, Offline Buses, Active Trips, Open Alerts (Overspeed / Route Deviation), and Average Fleet Speed. |
| `FR-DASH-02` | [MVP] | Update dashboard KPIs dynamically in real time as Socket.IO telemetry, online/offline, and alert events arrive. |
| `FR-DASH-03` | [MVP] | Display active alert triage feed showing severity, bus number, route, timestamp, and quick acknowledge action (for `ADMIN`/`OPERATOR`). |
| `FR-DASH-04` | [MVP] | Display per-route fleet operational summary (assigned buses, online count, active alerts per route). |
| `FR-DASH-05` | [MVP] | Display persistent "SIMULATED DEMO DATA — AHMEDABAD" indicator in the global header. |

---

## 4. Secure GPS Ingestion & Tracking Engine (`FR-INGEST`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-INGEST-01` | [MVP] | Expose `POST /api/v1/telemetry/ingest` (and optional batch `POST /api/v1/telemetry/ingest/batch`) authenticated via per-device API key (`X-Device-Id` + `X-Device-Key` or `Authorization: Device <key>`). |
| `FR-INGEST-02` | [MVP] | Validate payload strictly with Zod: `deviceId`, `recordedAt` (ISO-8601 UTC, bounded clock skew), `latitude` (-90..90), `longitude` (-180..180), `speedKmh` (0..180), `heading` (0..360), `seq` (non-negative integer), `accuracyMeters` (optional), `ignition` (optional boolean). |
| `FR-INGEST-03` | [MVP] | Reject telemetry from inactive/revoked devices or devices unbound from any active bus with clear structured `401`/`403`/`409` error codes. |
| `FR-INGEST-04` | [MVP] | Detect and suppress duplicate GPS events using `(deviceId, recordedAt)` and/or `(deviceId, seq)` idempotency checks without raising false alerts or duplicating DB rows. |
| `FR-INGEST-05` | [MVP] | Detect out-of-order events (`event.recordedAt < redisLive.lastRecordedAt`): persist valid historical telemetry point to PostgreSQL (`is_out_of_order = true`) and update trip stats if applicable, **without overwriting** newer Redis live position, heading, speed, or H3 heatmap cell. |
| `FR-INGEST-06` | [MVP] | For in-order events, atomically update Redis live vehicle state, refresh online TTL (e.g., 20s), update H3 heatmap counters via Lua, insert into PostgreSQL `telemetry_points`, and broadcast `bus:telemetry` over Socket.IO. |
| `FR-INGEST-07` | [MVP] | Automatically transition a bus to `ONLINE` when an in-order ping arrives for a previously `OFFLINE` bus, emit `bus:online`, and update Redis/DB status. |

---

## 5. Online / Offline Detection & Reconciliation (`FR-OFFLINE`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-OFFLINE-01` | [MVP] | Each active bus maintains a Redis presence/TTL key (`tp:bus:ttl:{busId}`) with a configurable TTL (default `20 seconds` = 4× the 5s ping interval). |
| `FR-OFFLINE-02` | [MVP] | A periodic background sweeper (every `5 seconds`) + optional Redis keyspace expiration listener detects buses whose presence TTL expired or `lastSeenAt` exceeds threshold. |
| `FR-OFFLINE-03` | [MVP] | Upon offline transition, atomically mark bus `OFFLINE` in Redis, decrement its active H3 hex counter (preventing ghost density on the heatmap), update bus status in PostgreSQL, and broadcast `bus:offline` to connected clients. |
| `FR-OFFLINE-04` | [MVP] | Provide a deterministic reconciliation routine (startup + periodic safety check) that recalculates H3 hex counts from the authoritative set of currently `ONLINE` buses in Redis to eliminate any drift. |

---

## 6. Live GPS Tracking Map (`FR-MAP`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-MAP-01` | [MVP] | Render an interactive Leaflet + OpenStreetMap map centered on Ahmedabad (`23.0225° N, 72.5714° E`). |
| `FR-MAP-02` | [MVP] | Render all 5 simulated route polylines and stop markers with toggleable visibility and route filtering. |
| `FR-MAP-03` | [MVP] | Render live bus markers rotated by `heading`, color-coded by operational state (`ONLINE`, `OVERSPEED`, `DEVIATED`, `OFFLINE`). |
| `FR-MAP-04` | [MVP] | Hydrate initial map state via `GET /api/v1/tracking/live` and apply real-time deltas via Socket.IO (`bus:telemetry`, `bus:online`, `bus:offline`, `alert:created`). |
| `FR-MAP-05` | [MVP] | Clicking a bus opens a telemetry inspection drawer showing bus code, route, speed, heading, coordinates, H3 cell ID, last seen timestamp, active trip, recent alerts, and link to trip history. |

---

## 7. H3 Bus Density Heatmap (`FR-HEATMAP`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-HEATMAP-01` | [MVP] | Compute H3 index (`h3-js` `latLngToCell`) at Resolution 8 (~0.74 km² avg hex area) for every valid in-order GPS update. |
| `FR-HEATMAP-02` | [MVP] | Maintain active bus counts per H3 hex in Redis using an atomic Lua script that handles first-seen, same-hex no-op, cross-hex move (`prevHex--`, `newHex++`), and cleanup when count reaches `0`. |
| `FR-HEATMAP-03` | [MVP] | Expose `GET /api/v1/heatmap/live` returning active H3 hex cells, bus counts, and GeoJSON polygon boundaries (`cellToBoundary`) for Leaflet rendering. |
| `FR-HEATMAP-04` | [MVP] | Broadcast throttled/delta H3 heatmap updates over Socket.IO (`heatmap:update`) and render color-ramped translucent hex polygons on the map. |
| `FR-HEATMAP-05` | [ADV] | Support switching between H3 Resolution 7 (macro city overview) and Resolution 9 (corridor hotspot) or querying historical time-window heatmap from PostgreSQL telemetry. |

---

## 8. Overspeed & Route Deviation Alerts (`FR-ALERT`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-ALERT-01` | [MVP] | **Overspeed Detection:** Trigger an `OVERSPEED` alert when `speedKmh` exceeds the assigned route's `maxSpeedKmh` (default `60 km/h`) for an in-order ping, respecting per-bus cooldown (e.g., 60s) to prevent alert storms. |
| `FR-ALERT-02` | [MVP] | **Route Deviation Detection:** Using PostGIS `ST_Distance(point::geography, route.geom::geography)`, trigger a `ROUTE_DEVIATION` alert when a bus assigned to an active route is farther than `route.deviationThresholdMeters` (default `150 m`), respecting cooldown/consecutive-point threshold (e.g., 2 consecutive pings or immediate configurable threshold). |
| `FR-ALERT-03` | [MVP] | Persist alerts in PostgreSQL with severity (`WARNING`, `CRITICAL`), measured value (speed or distance in meters), spatial point, bus, route, and trip reference. |
| `FR-ALERT-04` | [MVP] | Broadcast newly created alerts in real time via Socket.IO (`alert:created`) and auto-resolve or allow manual resolution. |
| `FR-ALERT-05` | [MVP] | `ADMIN` and `OPERATOR` can acknowledge (`ACKNOWLEDGED`) or resolve (`RESOLVED`) alerts with optional resolution notes via `PATCH /api/v1/alerts/:id/acknowledge` and `/resolve`, recorded in audit logs. `VIEWER` has read-only access. |

---

## 9. Fleet Management (`FR-FLEET`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-FLEET-01` | [MVP] | List, search, and filter buses by status (`ACTIVE`, `MAINTENANCE`, `RETIRED`), connectivity (`ONLINE`, `OFFLINE`), and assigned route. |
| `FR-FLEET-02` | [MVP] | `ADMIN` and `OPERATOR` can create and update buses (fleet number, simulated registration plate, model, passenger capacity, assigned route, operational status). |
| `FR-FLEET-03` | [MVP] | `ADMIN` can retire/archive a bus (soft delete / status change preserving historical trips and telemetry). |

---

## 10. GPS Device Management (`FR-DEV`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-DEV-01` | [MVP] | List GPS devices with hardware UID, firmware label, bound bus, status (`ACTIVE`, `SUSPENDED`, `REVOKED`), and last heartbeat timestamp. |
| `FR-DEV-02` | [MVP] | `ADMIN` can register a new GPS device, generating a high-entropy device API key shown **once** on creation (only salted hash stored in PostgreSQL). |
| `FR-DEV-03` | [MVP] | `ADMIN` can bind/unbind a GPS device to a bus (enforcing 1:1 active binding) and rotate or revoke a device API key immediately (invalidating Redis auth cache). |

---

## 11. Routes & Stops Management (`FR-ROUTE`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-ROUTE-01` | [MVP] | View all 5 seeded Ahmedabad routes with route code, name, color, distance (computed via PostGIS `ST_Length`), speed limit, deviation threshold, and ordered stops. |
| `FR-ROUTE-02` | [MVP] | `ADMIN` and `OPERATOR` can create or update route metadata (name, speed limit, deviation threshold, active flag) and stop details. |
| `FR-ROUTE-03` | [ADV] | Interactive map polyline & stop editor for creating new synthetic routes directly on the Leaflet map. |

---

## 12. Trip History & Playback (`FR-TRIP`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-TRIP-01` | [MVP] | Track trips (`SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`) linked to a bus and route, automatically recording `startedAt`, `endedAt`, `distanceMeters`, `maxSpeedKmh`, and `alertCount`. |
| `FR-TRIP-02` | [MVP] | Query historical trips filtered by bus, route, status, and date range via `GET /api/v1/trips`. |
| `FR-TRIP-03` | [MVP] | Retrieve ordered GPS breadcrumb points for a trip (`GET /api/v1/trips/:id/telemetry`) and render the driven trajectory polyline vs. planned route polyline on the map. |
| `FR-TRIP-04` | [ADV] | Interactive timeline scrubber for animated trip replay with speed/timestamp cursor. |

---

## 13. Audit Logging (`FR-AUDIT`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-AUDIT-01` | [MVP] | Automatically record immutable audit log entries for authentication events (login success/failure, logout, refresh reuse), all write mutations (fleet, devices, routes, alerts, users), and device key rotations. |
| `FR-AUDIT-02` | [MVP] | Each audit entry captures `actorUserId`, `actorRole`, `action`, `resourceType`, `resourceId`, `ipAddress`, `userAgent`, `requestId`, sanitized `metadata` (never passwords/secrets), and `createdAt`. |
| `FR-AUDIT-03` | [MVP] | `ADMIN` can query and filter audit logs (`GET /api/v1/audit-logs`) by actor, action, resource, and time range. `OPERATOR` and `VIEWER` are denied (`403 Forbidden`). |

---

## 14. API Documentation & Simulator (`FR-DOCS`, `FR-SIM`)

| ID | Priority | Requirement |
| :--- | :--- | :--- |
| `FR-DOCS-01` | [MVP] | Serve interactive OpenAPI 3.1 Swagger UI at `/api/docs` and raw spec at `/api/docs.json`, documenting all endpoints, auth schemes, schemas, and error responses. |
| `FR-SIM-01` | [MVP] | Provide a TypeScript GPS simulator service/CLI that simulates 20 buses moving along the 5 Ahmedabad routes every 5 seconds, with CLI/env options to trigger overspeed, route deviation, duplicate packet, out-of-order packet, and temporary offline scenarios. |
