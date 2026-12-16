# TransitPulse — GPS Tracking Engine & Simulator Design

> **Simulation Notice:** The simulator generates synthetic GPS trajectories along 5 fictional Ahmedabad corridors. Fault injection (overspeed, route deviation, duplicate frames, out-of-order frames, offline blackouts) is built in for deterministic verification.

---

## 1. Ingestion & Ordering Decision Flow

```mermaid
flowchart TD
    A["Receive POST /api/v1/telemetry/ingest"] --> B["Authenticate Device (X-Device-Id + X-Device-Key)"]
    B -->|Invalid / Revoked| R1["401 / 403 Reject"]
    B -->|Valid, Unbound| R2["409 Conflict: No Bound Bus"]
    B -->|Valid & Bound| C["Zod Validate Payload & Timestamp Skew"]
    C -->|Invalid| R3["400 Validation Error"]
    C -->|Valid| D{"Check Redis Dedup Key<br/>tp:ingest:dedup:deviceId:seq"}
    D -->|Exists| R4["200 OK: duplicate_ignored"]
    D -->|New| E["Set Dedup Key (TTL 300s; rollback DEL on DB error)"]
    E --> F{"Monotonic Check inside Lua<br/>(with TS fast pre-check)"}
    F -->|Stale / -1: Out-of-Order| G["Insert telemetry_points (is_out_of_order = true)"]
    G --> H{"DB Unique Constraint<br/>(device_id, recorded_at) Conflict?"}
    H -->|Yes| R4
    H -->|No| R5["202 Accepted: out_of_order_archived<br/>(Live Redis state & H3 NOT regressed)"]
    F -->|In-Order| I["Compute H3 Index (Res 8) + Velocity Segment Check"]
    I --> J["Execute Redis Lua: Check Ordering + Update Live Hash,<br/>20s TTL, Online Set & Atomic H3 Counters"]
    J --> K["Insert telemetry_points (PostGIS Point 4326)<br/>& Update Active Trip / Bus Snapshot in PG"]
    K --> L["Evaluate Alert Rules (Overspeed + PostGIS Deviation;<br/>tp:alert:active skips DB read on compliant pings)"]
    L --> M["Emit Socket.IO: bus:telemetry (+ bus:online, heatmap:update, alert:created)"]
    M --> R6["200 OK: processed"]
```

---

## 2. Duplicate & Out-of-Order Guarantees

1. **Two-Layer Deduplication & Failure Safety:**
   - **Fast Path (Redis):** `SET tp:ingest:dedup:{deviceId}:{seq} "1" EX 300 NX` catches immediate network retries in sub-millisecond time. If PostgreSQL or downstream persistence throws an error, the `try/catch` block runs `redis.del(dedupKey)` before rethrowing so legitimate retries are never dropped.
   - **Durable Backstop (PostgreSQL):** Unique constraint `UNIQUE (device_id, recorded_at)` catches duplicate replays even after the 300s Redis dedup window expires (`ON CONFLICT DO NOTHING` / `P2002` handled gracefully as `duplicate_ignored`).
2. **Atomic Monotonic Live State Protection (Out-of-Order Handling):**
   - `update_bus_live_and_h3.lua` inspects `tp:bus:live:{busId}` (`lastRecordedAt` and `seq`) **atomically inside Redis Lua** (paired with a TypeScript fast pre-check). If an older or concurrent out-of-order frame arrives (`recordedAt < lastRecordedAt`, or equal timestamp with `seq <= stored seq`), Lua returns `{-1}` without modifying Redis coordinates, speed, TTL, or H3 counters.
   - Late packets never trigger false live overspeed/deviation alerts; they are persisted in `telemetry_points` with `is_out_of_order = true` so historical trip playback remains complete and chronologically sortable (`ORDER BY recorded_at ASC`).
3. **Bounded Telemetry Retention (`retention.ts`):**
   - `TelemetryRetentionJob` runs hourly (`TELEMETRY_RETENTION_INTERVAL_MS`, default `3600000 ms`) to prune `telemetry_points` older than `TELEMETRY_RETENTION_DAYS` (default `30`) in bounded `5,000`-row `ctid` batches without locking the table.

---

## 3. Online / Offline Detection Lifecycle

```mermaid
stateDiagram-v2
    [*] --> OFFLINE : Bus Seeded / System Boot
    OFFLINE --> ONLINE : Valid In-Order Ping Received<br/>(Lua adds to tp:buses:online + sets 20s TTL)
    ONLINE --> ONLINE : Subsequent In-Order Ping<br/>(Refreshes 20s TTL)
    ONLINE --> OFFLINE : Sweeper Detects Expired tp:bus:ttl:busId<br/>(Lua removes from online set + decrements H3 hex)
```

### Offline Sweeper Mechanics
- **Heartbeat Interval:** 5 seconds (simulated GPS cadence).
- **Presence TTL:** `20 seconds` (tolerates up to 3 consecutive dropped packets before marking `OFFLINE`).
- **Sweeper Loop (`setInterval` every `5000 ms`):**
  1. Reads members of `tp:buses:online`.
  2. Checks existence of `tp:bus:ttl:{busId}` via Redis pipeline.
  3. For any `busId` whose TTL key has expired, invokes `mark_bus_offline.lua`:
     - Atomically verifies `tp:bus:ttl:{busId}` is still absent (prevents race with a concurrent arriving ping!).
     - Removes `busId` from `tp:buses:online`.
     - Decrements the bus's credited H3 hex in `tp:h3:res8:counts` (deleting the field if count reaches `0`) and deletes `tp:bus:h3:{busId}`.
     - Sets `tp:bus:live:{busId}.status = "OFFLINE"`.
  4. Updates `buses.connectivity_status = 'OFFLINE'` in PostgreSQL and emits `bus:offline` + `heatmap:update` via Socket.IO.

---

## 4. Spatial Alert Engine

Alert rules implement a shared `IAlertRule` interface and use Redis cooldown keys (`tp:alert:cooldown:{busId}:{type}`, TTL `60s`) to avoid flooding operators on sustained violations.

### 4.1 Overspeed Rule
- **Condition:** `payload.speedKmh > route.maxSpeedKmh` (default `60 km/h`, or global fallback `65 km/h` if route unassigned).
- **Severity:**
  - `WARNING`: Exceeds threshold by `1–15 km/h`.
  - `CRITICAL`: Exceeds threshold by `> 15 km/h`.

### 4.2 Route Deviation Rule (PostGIS)
- **Precondition:** Bus has an `assigned_route_id` with an active `LineString` geometry.
- **Query:** Parameterized PostGIS geodetic check:
  ```sql
  SELECT ST_Distance(
    ST_SetSRID(ST_MakePoint($1::double precision, $2::double precision), 4326)::geography,
    r.geom::geography
  ) AS deviation_meters
  FROM routes r
  WHERE r.id = $2::uuid;
  ```
- **Condition:** `deviation_meters > route.deviationThresholdMeters` (default `150 m`).
- **Severity:**
  - `WARNING`: `150 m < deviation <= 400 m`.
  - `CRITICAL`: `deviation > 400 m`.
- **Incident Grouping & Auto-Recovery:**
  - Repeated violations for an active `(busId, type)` incident increment `occurrence_count`, update `last_seen_at`, and emit throttled `alert:updated` events instead of flooding duplicate rows.
  - Two consecutive compliant in-order pings (`tp:alert:recovery:{busId}:{type}`) automatically resolve active incidents (`auto_resolved = true`) while preserving history.
- **Trip Distance Integrity:** Segment distances are validated against elapsed time (`0 < dt <= 120s`), step distance (`<= 2000 m`), and implied velocity (`<= 130 km/h`). Teleportation jumps are flagged in `raw_meta.distanceExcluded = true` and excluded from `trips.distance_meters` without deleting raw telemetry.

---

## 5. Ahmedabad GPS Simulator (`apps/simulator`)

- **5 Synthetic Routes:** Dense polyline waypoints across SG Highway, Ashram Road, Central Loop, East-West Naroda–Bopal, and Riverfront South.
- **20 Virtual Buses:** 4 buses per route, staggered at different initial route offsets (0%, 25%, 50%, 75%) and opposing directions so the city map immediately looks alive.
- **Realistic Motion:**
  - Interpolates position every 5s along route segments at realistic urban speeds (`22–48 km/h`), briefly dwelling (`0 km/h`) at synthetic stops.
  - Computes true bearing (`heading` 0–360°) between consecutive waypoints + minor GPS jitter (±3 m).
- **Deterministic Scenario Flags (CLI / Env):**
  - `--overspeed-bus BUS-TP-003`: Periodically injects `78 km/h` bursts.
  - `--deviate-bus BUS-TP-007`: Temporarily shifts bus ~280 m off corridor for 30s before returning.
  - `--faults`: Periodically sends 1 duplicate frame, 1 delayed out-of-order frame, and simulates a 25s signal drop on `BUS-TP-019` to demonstrate offline detection + H3 decrement + automatic recovery.
