# TransitPulse — API & WebSocket Design

> **Simulation Notice:** API responses include `simulated: true` metadata on fleet, route, and telemetry resources to make demonstration status unambiguous.

---

## 1. Conventions & Standards

- **Base URL:** `/api/v1`
- **Documentation:** Interactive Swagger UI at `/api/docs`; OpenAPI 3.1 JSON at `/api/docs.json`.
- **Content Type:** `application/json` (UTF-8), max request body `100kb` (exceeding payloads return `413 PAYLOAD_TOO_LARGE`).
- **Timestamps:** ISO-8601 UTC strings (`2026-12-15T13:45:00.000Z`).
- **Correlation ID:** Every request receives or propagates `X-Request-Id`, returned in response headers and error payloads.

### 1.1 Standard Success Envelope
Single resource or action:
```json
{
  "data": { ... },
  "meta": {
    "requestId": "req_01J...",
    "simulated": true
  }
}
```
Paginated collection:
```json
{
  "data": [ ... ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 145,
    "totalPages": 8
  },
  "meta": {
    "requestId": "req_01J..."
  }
}
```

### 1.2 Standard Error Envelope
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid GPS coordinates provided.",
    "details": [
      { "field": "latitude", "issue": "Must be between -90 and 90" }
    ],
    "requestId": "req_01J..."
  }
}
```

---

## 2. REST Endpoints & RBAC Matrix

### 2.1 Health & Docs (Public)
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Public | Liveness check (`{ status: "ok", uptime }`). |
| `GET` | `/api/v1/health/ready` | Public | Readiness check verifying PostgreSQL, PostGIS, and Redis connectivity. |
| `GET` | `/api/docs` | Public | Swagger UI. |
| `GET` | `/api/docs.json` | Public | OpenAPI 3.1 specification. |

### 2.2 Authentication (`/api/v1/auth`)
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | Public (IP+email & IP limiters) | Email + password login → access JWT (`HS256`) + `HttpOnly` refresh cookie (`tp_refresh_token`, omitted from JSON). |
| `POST` | `/api/v1/auth/refresh` | Public (Refresh Cookie / CLI Token) | Atomically rotate refresh token and issue new access JWT + rotated cookie (omitted from JSON). |
| `POST` | `/api/v1/auth/logout` | Any Authenticated | Revoke current refresh token family. |
| `GET` | `/api/v1/auth/me` | Any Authenticated | Get current user profile and role. |

### 2.3 Users (`/api/v1/users`) — `[ADV]`
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/users` | `ADMIN` | List portal users. |
| `POST` | `/api/v1/users` | `ADMIN` | Create portal user with assigned role. |
| `PATCH` | `/api/v1/users/:id` | `ADMIN` | Update role or `isActive` status (revokes refresh tokens on deactivation/role change). |

### 2.4 GPS Telemetry Ingestion (`/api/v1/telemetry`)
| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/telemetry/ingest` | Device Auth (`X-Device-Id` + `X-Device-Key`) | Ingest a single GPS frame. |
| `POST` | `/api/v1/telemetry/ingest/batch` | Device Auth (`X-Device-Id` + `X-Device-Key`) | Optional `[ADV]` batch ingest (up to 50 chronological frames per device). |

**Ingestion Request Payload:**
```json
{
  "recordedAt": "2026-12-15T13:45:00.000Z",
  "seq": 1042,
  "latitude": 23.03012,
  "longitude": 72.51784,
  "speedKmh": 42.5,
  "heading": 185.0,
  "accuracyMeters": 6.5,
  "ignition": true
}
```

**Ingestion Responses:**
- `200 OK`: `{ "data": { "status": "processed", "busId": "...", "h3Index": "883c...", "connectivity": "ONLINE" } }`
- `200 OK`: `{ "data": { "status": "duplicate_ignored", "reason": "seq_already_processed" } }`
- `202 Accepted`: `{ "data": { "status": "out_of_order_archived", "reason": "older_than_live_timestamp" } }`
- `401 Unauthorized` / `403 Forbidden`: Invalid/revoked device key or suspended device.
- `409 Conflict`: Device is not bound to an active bus.

### 2.5 Live Tracking & Overview (`/api/v1/tracking`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/tracking/overview` | `ADMIN`, `OPERATOR`, `VIEWER` | Aggregated KPIs (online/offline counts, active trips, open alerts, avg speed, route summaries). |
| `GET` | `/api/v1/tracking/analytics` | `ADMIN`, `OPERATOR`, `VIEWER` | 5-minute historical speed & incident buckets queried directly from PostgreSQL `telemetry_points` and `alerts`. |
| `GET` | `/api/v1/tracking/live` | `ADMIN`, `OPERATOR`, `VIEWER` | Snapshot of all buses' live state from Redis (`routeId`, `status` filterable). |
| `GET` | `/api/v1/tracking/buses/:busId` | `ADMIN`, `OPERATOR`, `VIEWER` | Detailed live state + recent telemetry points + open alerts for one bus. |

### 2.6 H3 Heatmap (`/api/v1/heatmap`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/heatmap/live` | `ADMIN`, `OPERATOR`, `VIEWER` | Active H3 Resolution 8 hexes, bus counts, centroid `[lat, lng]`, and GeoJSON polygon boundaries. |
| `POST` | `/api/v1/heatmap/reconcile` | `ADMIN` | Trigger manual Redis H3 counter reconciliation and return diff report. |

### 2.7 Fleet Management (`/api/v1/buses`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/buses` | `ADMIN`, `OPERATOR`, `VIEWER` | Paginated fleet list with route, device, and live connectivity status. |
| `GET` | `/api/v1/buses/:id` | `ADMIN`, `OPERATOR`, `VIEWER` | Get single bus details. |
| `POST` | `/api/v1/buses` | `ADMIN`, `OPERATOR` | Register a new bus. |
| `PATCH` | `/api/v1/buses/:id` | `ADMIN`, `OPERATOR` | Update bus metadata, route assignment, or operational status. |
| `DELETE` | `/api/v1/buses/:id` | `ADMIN` | Soft-retire bus (`operational_status = RETIRED`). |

### 2.8 GPS Device Management (`/api/v1/devices`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/devices` | `ADMIN`, `OPERATOR`, `VIEWER` | List GPS devices (never returns key hashes; only `apiKeyPrefix`). |
| `POST` | `/api/v1/devices` | `ADMIN` | Provision GPS device; returns plaintext API key **once** in response. |
| `PATCH` | `/api/v1/devices/:id` | `ADMIN` | Update status (`ACTIVE`/`SUSPENDED`/`REVOKED`) or bind/unbind `busId`. |
| `POST` | `/api/v1/devices/:id/rotate-key` | `ADMIN` | Generate new API key, invalidate Redis auth cache, return new key **once**. |

### 2.9 Routes & Stops (`/api/v1/routes`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/routes` | `ADMIN`, `OPERATOR`, `VIEWER` | List all routes with GeoJSON `LineString`, computed distance, speed/deviation thresholds, and bus counts. |
| `GET` | `/api/v1/routes/:id` | `ADMIN`, `OPERATOR`, `VIEWER` | Get route GeoJSON + ordered stops list. |
| `POST` | `/api/v1/routes` | `ADMIN` | Create synthetic route with stops and PostGIS geometry. |
| `PATCH` | `/api/v1/routes/:id` | `ADMIN`, `OPERATOR` | Update route name, `maxSpeedKmh`, `deviationThresholdMeters`, `isActive`. |

### 2.10 Trips & History (`/api/v1/trips`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/trips` | `ADMIN`, `OPERATOR`, `VIEWER` | Filter trips by `busId`, `routeId`, `status`, `from`, `to`. |
| `POST` | `/api/v1/trips` | `ADMIN`, `OPERATOR` | Start/schedule a trip for a bus on a route. |
| `PATCH` | `/api/v1/trips/:id/complete` | `ADMIN`, `OPERATOR` | Complete/cancel an active trip. |
| `GET` | `/api/v1/trips/:id/telemetry` | `ADMIN`, `OPERATOR`, `VIEWER` | Ordered GPS breadcrumb history (`recordedAt`, `lat`, `lng`, `speedKmh`, `heading`, `isOutOfOrder`) for map playback. |

### 2.11 Alerts (`/api/v1/alerts`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/alerts` | `ADMIN`, `OPERATOR`, `VIEWER` | Paginated alerts filtered by `type`, `severity`, `status`, `busId`, `routeId`. |
| `PATCH` | `/api/v1/alerts/:id/acknowledge` | `ADMIN`, `OPERATOR` | Mark alert `ACKNOWLEDGED`. |
| `PATCH` | `/api/v1/alerts/:id/resolve` | `ADMIN`, `OPERATOR` | Mark alert `RESOLVED` with optional `resolutionNote`. |

### 2.12 Audit Logs (`/api/v1/audit-logs`)
| Method | Path | Roles | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/audit-logs` | `ADMIN` ONLY | Query immutable audit log trail (`actorUserId`, `action`, `resourceType`, `from`, `to`). |

---

## 3. Socket.IO Real-Time Contract

### 3.1 Connection & Authentication
- **Namespace:** `/realtime`
- **Handshake:** Client passes JWT access token in `auth: { token }`. Server verifies JWT signature/expiry during `io.use(...)` middleware before allowing connection.
- **Rooms:**
  - `fleet:all` (joined automatically by authenticated clients)
  - `route:{routeId}` (optional subscription for focused filtering)
  - `bus:{busId}` (joined when inspecting a specific vehicle drawer)

### 3.2 Server-to-Client Events

| Event Name | Payload Summary | Trigger |
| :--- | :--- | :--- |
| `bus:telemetry` | `{ busId, fleetNumber, routeId, lat, lng, speedKmh, heading, h3Index, recordedAt, status: "ONLINE" }` | Valid in-order GPS ingestion |
| `bus:online` | `{ busId, fleetNumber, routeId, lastSeenAt }` | Bus transitions from `OFFLINE` to `ONLINE` |
| `bus:offline` | `{ busId, fleetNumber, routeId, lastSeenAt, reason: "ttl_expired" }` | Presence TTL expired / sweeper detection |
| `heatmap:update` | `{ resolution: 8, updatedCells: [{ h3Index, count, boundary }], removedCells: [h3Index] }` | Hex cell count changes on move or offline |
| `alert:created` | `{ id, busId, fleetNumber, routeId, type, severity, measuredValue, thresholdValue, lat, lng, message, createdAt }` | Overspeed or Route Deviation triggered |
| `alert:updated` | `{ id, status, acknowledgedBy, acknowledgedAt, resolvedAt }` | Operator/Admin acknowledges or resolves alert |
