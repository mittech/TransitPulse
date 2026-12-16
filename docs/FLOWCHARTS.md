# TransitPulse — Project Flowcharts

> **Purpose:** Visual end-to-end flowcharts of the TransitPulse Real-Time Transit Intelligence Platform, verified directly against the implemented codebase (`apps/api`, `apps/web`, `apps/simulator`, `packages/shared`).

---

## 1. Master End-to-End System Flowchart

```mermaid
flowchart TD
    SIM["GPS Simulator (20 Buses / 5 Routes / 5s Tick)\napps/simulator/src/runner.ts"] -->|"POST /api/v1/telemetry/ingest\nX-Device-Id + X-Device-Key"| GW["Express Security & Validation Pipeline\nRate Limit + Device Auth + Zod"]

    GW -->|"Invalid Key / Inactive / Unbound"| ERR["401 / 403 / 409 Structured Error"]
    GW -->|"Valid Payload"| DEDUP{"Redis Dedup Check\ntp:ingest:dedup:deviceId:seq"}

    DEDUP -->|"Exists"| DUP["200 OK (duplicate_ignored)"]
    DEDUP -->|"New Event"| ORDER{"Out-of-Order Check\nrecordedAt < live.lastRecordedAt?"}

    ORDER -->|"Yes (Late Frame)"| OOO["Insert telemetry_points (is_out_of_order = true)\n202 Accepted (Live Redis NOT regressed)"]
    ORDER -->|"No (In-Order)"| DIST["Velocity & Gap Distance Guard\ndt <= 120s, step <= 2000m, speed <= 130 km/h"]

    DIST --> PG["PostgreSQL 17 + PostGIS 3.5.2\nInsert telemetry_points (Point 4326)\nUpdate bus snapshot, device heartbeat, trip distance"]
    PG --> LUA["Atomic Redis 7.4 Lua Script\nupdate_bus_live_and_h3.lua\nUpdate live hash + 20s TTL + H3 Res-8 counts"]

    LUA --> ALERT["Spatial Alert Engine\nOverspeed Rule + PostGIS ST_Distance Deviation"]
    ALERT --> SIO["Socket.IO /realtime Hub\nEmit bus:telemetry, bus:online, heatmap:update, alert:created/updated"]

    SIO --> UI["React Control Room (apps/web)\nTransitContext + Leaflet Map + H3 Hexagons + Ops Pages"]

    SWEEP["Background Offline Sweeper (Every 5s)\napps/api/src/modules/tracking/offline-sweeper.ts"] -->|"TTL Expired?"| OFFLUA["Atomic Redis Lua\nmark_bus_offline.lua\nRemove from online set + decrement H3 count"]
    OFFLUA --> PG_OFF["Update buses.connectivity_status = OFFLINE"]
    OFFLUA --> SIO
```

---

## 2. GPS Ingestion, Ordering & Distance Validation Flowchart

```mermaid
flowchart TD
    START(["Incoming POST /api/v1/telemetry/ingest"]) --> AUTH{"Valid X-Device-Id &\nX-Device-Key in Redis/PG?"}
    AUTH -->|"No / Suspended / Unbound"| REJ1["Reject 401 / 403 / 409"]
    AUTH -->|"Yes"| ZOD{"Zod Schema & Clock Skew Valid?\n(<= +30s future, <= 30d past)"}
    ZOD -->|"No"| REJ2["Reject 400 VALIDATION_ERROR"]
    ZOD -->|"Yes"| RD_DEDUP{"Redis SET NX\ntp:ingest:dedup:deviceId:seq"}
    RD_DEDUP -->|"Already Exists"| RET_DUP1["Return 200 duplicate_ignored"]
    RD_DEDUP -->|"Acquired (300s TTL;\nDEL on DB Error)"| LIVE_READ["TS Fast Check + Atomic Lua Order Check\nin update_bus_live_and_h3.lua"]

    LIVE_READ --> CMP{"Stale Frame?\nrecordedAt < prev OR (eq & seq <= prevSeq)"}
    CMP -->|"Yes: Out-of-Order"| INS_OOO["INSERT telemetry_points (is_out_of_order = true)\nraw_meta.distanceExcluded = true\nON CONFLICT DO NOTHING"]
    INS_OOO --> OOO_CONF{"Inserted Row?"}
    OOO_CONF -->|"0 rows"| RET_DUP2["Return 200 duplicate_ignored"]
    OOO_CONF -->|"1 row"| INC_PT["Increment trip.point_count\nSkip Redis/H3/Alert updates"] --> RET_202["Return 202 out_of_order_archived"]

    CMP -->|"No: In-Order"| VEL{"Valid Segment?\ndt in (0, 120s], dist <= 2000m, implied <= 130 km/h"}
    VEL -->|"No (Teleport Jump)"| EXCL["stepDist = 0\nFlag raw_meta.distanceExcluded = true"]
    VEL -->|"Yes"| KEEP["stepDist = Haversine meters"]

    EXCL & KEEP --> INS_IN["INSERT telemetry_points (is_out_of_order = false)\nON CONFLICT (device_id, recorded_at) DO NOTHING"]
    INS_IN --> IN_CONF{"Inserted Row?"}
    IN_CONF -->|"0 rows"| RET_DUP3["Return 200 duplicate_ignored"]
    IN_CONF -->|"1 row"| RUN_LUA["Execute update_bus_live_and_h3.lua\n(-1 stale abort, or update hash + 20s TTL + H3)"]
    RUN_LUA --> UPD_PG["Update Bus, Device Heartbeat, Trip Stats"]
    UPD_PG --> EVAL_ALT["Evaluate Alert Rules + Emit Socket.IO"]
    EVAL_ALT --> RET_200["Return 200 processed"]
```

---

## 3. Alert Incident Grouping & Auto-Recovery Flowchart

```mermaid
flowchart TD
    PING(["In-Order Telemetry Point"]) --> RULES["Evaluate Rule\n1. Overspeed (speedKmh > maxSpeedKmh)\n2. Route Deviation (PostGIS ST_Distance > buffer)"]

    RULES -->|"Violation Detected"| CLEAR_REC["Delete Redis recovery streak\ntp:alert:recovery:busId:type"]
    CLEAR_REC --> ACTIVE_CHK{"Active Incident Exists?\nstatus IN (OPEN, ACKNOWLEDGED)"}

    ACTIVE_CHK -->|"Yes: Group Incident"| UPD_INC["UPDATE alerts:\noccurrence_count + 1\nlast_seen_at = recordedAt\nmeasured_value = MAX\nEscalate severity if CRITICAL"]
    UPD_INC --> THROT{"Escalated OR\n60s Cooldown Clear?"}
    THROT -->|"Yes"| EMIT_UPD1["Emit Socket.IO alert:updated"]
    THROT -->|"No"| DONE1(["Done (No Alert Flood)"])

    ACTIVE_CHK -->|"No: New Incident"| COOL{"Acquire 60s Redis Cooldown?\ntp:alert:cooldown:busId:type"}
    COOL -->|"Blocked"| DONE1
    COOL -->|"Acquired"| INS_INC["INSERT alerts (status = OPEN, occurrence_count = 1)\nIncrement trip.alert_count"]
    INS_INC --> EMIT_NEW["Emit Socket.IO alert:created"]

    RULES -->|"Compliant Reading"| HAS_ACT{"Redis Marker\ntp:alert:active:busId:type Exists?"}
    HAS_ACT -->|"No (Fast Skip DB Read)"| DONE2(["Nominal State"])
    HAS_ACT -->|"Yes (Confirm in PG)"| INCR_REC["INCR tp:alert:recovery:busId:type\n(TTL 120s)"]
    INCR_REC --> STREAK{"Streak >= 2\nConsecutive Compliant Pings?"}
    STREAK -->|"No (1st ping)"| DONE2
    STREAK -->|"Yes (Hysteresis Met)"| AUTO_RES["UPDATE alerts:\nstatus = RESOLVED, auto_resolved = true\nDEL tp:alert:active:busId:type"]
    AUTO_RES --> EMIT_UPD2["Emit Socket.IO alert:updated"]
```

---

## 4. H3 Heatmap Counter & Offline Sweeper Flowchart

```mermaid
flowchart TD
    subgraph IngestPath["In-Order Ping H3 Update (update_bus_live_and_h3.lua)"]
        L1["Read prevHex = GET tp:bus:h3:busId"] --> L2{"prevHex == newHex?"}
        L2 -->|"Yes"| L3["Keep counts unchanged\nRefresh 20s TTL & live hash"]
        L2 -->|"No"| L4{"prevHex exists?"}
        L4 -->|"Yes"| L5["HINCRBY counts prevHex -1\nIf <= 0 then HDEL counts prevHex"]
        L4 -->|"No (First Online)"| L6["Proceed to increment"]
        L5 & L6 --> L7["HINCRBY counts newHex +1\nSET tp:bus:h3:busId newHex\nSADD tp:buses:online busId\nSET tp:bus:ttl:busId 1 EX 20"]
    end

    subgraph SweeperPath["5s Offline Sweeper & 60s Reconciler"]
        S1["Every 5s: Read tp:buses:online"] --> S2["Pipeline EXISTS tp:bus:ttl:busId"]
        S2 -->|"TTL Exists"| S3["Bus stays ONLINE"]
        S2 -->|"TTL Expired (0)"| S4["Run mark_bus_offline.lua\n(Re-checks EXISTS ttlKey race guard)"]
        S4 -->|"Still Expired"| S5["SREM tp:buses:online\nDecrement prevHex in counts (HDEL if 0)\nDEL tp:bus:h3:busId\nHSET live status = OFFLINE"]
        S5 --> S6["Update PostgreSQL bus = OFFLINE\nEmit bus:offline & heatmap:update"]
        R1["Every 60s or Admin POST /heatmap/reconcile"] --> R2["Recompute counts from tp:buses:online\nRepair any orphan or drifted H3 hexes"]
    end
```

---

## 5. Authentication, Refresh Rotation & RBAC Flowchart

```mermaid
flowchart TD
    LOGIN["POST /api/v1/auth/login\n(Rate-limited 20/15m)"] --> VERIFY{"User Active &\nscrypt Password Valid?"}
    VERIFY -->|"No"| FAIL_AUD["Audit Log: AUTH_LOGIN_FAILED\nactorUserId = null, actorRole = ANONYMOUS"] --> R401["401 Invalid Credentials"]
    VERIFY -->|"Yes"| ISSUE["Issue 15m Access JWT + 7d Refresh Token\nStore SHA-256 hash + familyId in refresh_tokens\nSet HttpOnly cookie tp_refresh_token"]
    ISSUE --> OK_AUD["Audit Log: AUTH_LOGIN_SUCCESS"] --> R200["200 OK { accessToken, user }"]

    REQ(["Protected API Request\nAuthorization: Bearer JWT"]) --> JWT_CHK{"JWT Signature &\nExpiry Valid?"}
    JWT_CHK -->|"No"| TRY_REF["Frontend apiFetch calls\nPOST /api/v1/auth/refresh"]
    TRY_REF --> REUSE{"Refresh Token\nAlready Revoked?"}
    REUSE -->|"Yes (Reuse Attack!)"| REV_FAM["Revoke entire familyId in PG & Redis\nAudit: AUTH_REFRESH_REUSE_DETECTED"] --> FORCE_OUT["401 Session Revoked"]
    REUSE -->|"No (Valid)"| ROTATE["Revoke old token, issue rotated token\nReturn fresh 15m Access JWT"]

    JWT_CHK -->|"Yes"| USER_CHK{"Redis tp:user:status:userId\nisActive === true?"}
    USER_CHK -->|"Inactive / Missing"| R401B["401 ACCOUNT_INACTIVE"]
    USER_CHK -->|"Active"| RBAC{"Role Allowed on Route?\nADMIN / OPERATOR / VIEWER"}
    RBAC -->|"No"| R403["403 FORBIDDEN"]
    RBAC -->|"Yes"| EXEC["Execute Controller + Record Audit Log on Mutations"]
```

---

## 6. Frontend Control Room Navigation & Live State Sync Flowchart

```mermaid
flowchart LR
    BOOT(["App Mount"]) --> REHYDRATE["refreshSession() via HttpOnly Cookie"]
    REHYDRATE -->|"No Session"| LOGIN_UI["LoginView\n(Email / Password / Quick-Fill Roles)"]
    REHYDRATE -->|"Authenticated"| CTX["TransitContext\n1. Fetch REST Snapshots (seq-guarded)\n2. Connect Socket.IO /realtime"]

    CTX --> MERGE["Timestamp-Guarded Live Store\nBuses + Routes + H3 Cells + Alerts + Analytics"]
    MERGE --> BAR["Top Command Bar & Expandable Sidebar\nWS Status · Online Count · Alerts Pill · Last Synced"]

    BAR --> V1["OverviewPage\nKPIs + Health Bar + 60m Telemetry Trend + Matrix + Map"]
    BAR --> V2["LiveTrackingPage\nTop Filters + Fit Fleet + Follow + H3 Popups + Telemetry Drawer"]
    BAR --> V3["FleetPage\nSummary + Search/Sort + Detail Drawer + Add/Edit/Retire Modal"]
    BAR --> V4["DevicesPage\nProvision + One-Time Key Modal + Confirm Rotate/Suspend"]
    BAR --> V5["RoutesPage\n5 Corridors + Numbered Stops + Buffer Overlay + Rule Editor"]
    BAR --> V6["TripsPage\nBus/Route/Status Filters + Gap-Omitted Breadcrumbs + 1x-8x Replay"]
    BAR --> V7["AlertsPage\nSummary + Filters + Occurrences + Ack/Resolve Modal"]
    BAR -->|"ADMIN Only"| V8["AuditLogsPage\nDate/Actor/Action Filters + Redacted Metadata Drawer"]
```
