# TransitPulse — H3 Bus Density Heatmap Design

---

## 1. Why Uber H3?

Uber's **H3 Hierarchical Spatial Index** partitions Ahmedabad into uniform hexagonal cells, avoiding the edge-distortion and diagonal-distance artifacts of square latitude/longitude grids.

- **Library:** `h3-js` (`latLngToCell`, `cellToBoundary`, `cellToLatLng`).
- **Primary Resolution:** **Resolution 8**
  - Average hexagon area: **~0.737 km²**
  - Average edge length: **~461 m**
  - Ideal granularity for city-wide urban bus clustering across Ahmedabad's ~460 km² footprint (~600–700 total hexes citywide, with ~15–20 active hexes at any moment for 20 buses).
- **Advanced (`[ADV]`):** Resolution 7 (~5.16 km²) for macro regional zoom and Resolution 9 (~0.105 km²) for intersection-level corridor density.

---

## 2. Atomic Counter Problem & Redis Lua Solution

### The Concurrency Bug with Naive Read-Modify-Write
If two updates or an offline expiration occur concurrently:
1. Bus moves from Hex `A` to Hex `B` while the offline sweeper reads `A`.
2. Non-atomic `GET` → `DECR` → `INCR` can decrement the wrong hex, leave a `0` or `-1` ghost cell, or lose an increment.

### Solution: Single-Threaded Atomic Lua Execution
Redis executes Lua scripts atomically (`EVALSHA`). Every live position update runs **`update_bus_live_and_h3.lua`** and every offline transition runs **`mark_bus_offline.lua`**.

```mermaid
flowchart LR
    subgraph Move["Lua: update_bus_live_and_h3.lua"]
        M1["Read prevHex = GET tp:bus:h3:busId"] --> M2{"prevHex == newHex?"}
        M2 -->|Yes| M3["Keep counts unchanged<br/>Refresh TTL & live hash"]
        M2 -->|No| M4{"prevHex exists?"}
        M4 -->|Yes| M5["HINCRBY counts prevHex -1<br/>If <= 0 then HDEL counts prevHex"]
        M4 -->|No| M6["First time online"]
        M5 & M6 --> M7["HINCRBY counts newHex +1<br/>SET tp:bus:h3:busId newHex<br/>SADD tp:buses:online busId<br/>SET tp:bus:ttl:busId 1 EX 20"]
    end
```

### 2.1 Core Lua Script Logic (Specification)

**`update_bus_live_and_h3.lua`**
- **KEYS:**
  1. `tp:bus:live:{busId}`
  2. `tp:bus:ttl:{busId}`
  3. `tp:buses:online`
  4. `tp:bus:h3:{busId}`
  5. `tp:h3:res8:counts`
- **Behavior:**
  1. Check `SISMEMBER tp:buses:online busId` to detect `OFFLINE -> ONLINE` transition.
  2. Compare `prevHex = GET tp:bus:h3:{busId}` with `newHex`.
  3. If `prevHex` exists and `prevHex ~= newHex`:
     - `newPrevCount = HINCRBY tp:h3:res8:counts prevHex -1`
     - If `newPrevCount <= 0`, `HDEL tp:h3:res8:counts prevHex` (guarantees zero stale/negative entries).
  4. If `not prevHex` or `prevHex ~= newHex`:
     - `newCount = HINCRBY tp:h3:res8:counts newHex 1`
     - `SET tp:bus:h3:{busId} newHex`
  5. Update `HSET tp:bus:live:{busId}` fields (`lat`, `lng`, `speedKmh`, `heading`, `seq`, `h3Index`, `status="ONLINE"`, `lastRecordedAt`, `lastSeenAt`, `routeId`, `fleetNumber`, `tripId`).
  6. `SADD tp:buses:online busId` and `SET tp:bus:ttl:{busId} "1" EX 20`.
  7. Return JSON/array `[transitionedOnline, prevHex, prevCount, newHex, newCount]`.

**`mark_bus_offline.lua`**
- **Race Guard:** First checks `EXISTS tp:bus:ttl:{busId}`. If `1` (a ping arrived right before the sweeper executed), aborts and returns `0` (`still_online`).
- Otherwise:
  1. `SREM tp:buses:online busId`
  2. `prevHex = GET tp:bus:h3:{busId}`
  3. If `prevHex`, decrements `tp:h3:res8:counts[prevHex]` (and `HDEL` if `<= 0`), then `DEL tp:bus:h3:{busId}`.
  4. `HSET tp:bus:live:{busId} status "OFFLINE"`.
  5. Returns `[1, prevHex, remainingCount]`.

---

## 3. Reconciliation Algorithm (Zero-Drift Guarantee)

Even with atomic Lua scripts, operational resilience requires self-healing against manual Redis edits or partial crash recovery:

1. **Frequency:** Runs on API startup and every **60 seconds** (plus on-demand `POST /api/v1/heatmap/reconcile` for `ADMIN`).
2. **Algorithm:**
   - Fetch all `busId`s in `tp:buses:online`.
   - For each `busId`, check `tp:bus:ttl:{busId}`: if expired, run `mark_bus_offline.lua`.
   - For remaining online buses, compute expected `expectedCounts[h3Index] += 1` from `tp:bus:h3:{busId}` (or `tp:bus:live:{busId}.h3Index`).
   - Compare `expectedCounts` against `HGETALL tp:h3:res8:counts`.
   - If any hex count differs (or an orphaned hex exists), repair `tp:h3:res8:counts` atomically and log a structured `WARN` (`heatmap_reconciliation_drift_repaired`) with diff counts.

**Invariant Verified by Tests:**
$$\sum_{h \in \text{H3}} \text{count}(h) \;=\; \left|\text{tp:buses:online}\right|$$

---

## 4. API & Leaflet Rendering

- **REST Endpoint:** `GET /api/v1/heatmap/live` reads `HGETALL tp:h3:res8:counts`, converts each `h3Index` via `cellToBoundary(h3Index)` (formatted as `[lat, lng]` rings for Leaflet `L.polygon` or GeoJSON `[lng, lat]`), and returns:
  ```json
  {
    "data": {
      "resolution": 8,
      "totalOnlineBuses": 19,
      "cells": [
        {
          "h3Index": "883da18967fffff",
          "busCount": 3,
          "center": [23.0258, 72.5071],
          "boundary": [[23.029, 72.504], [23.027, 72.511], "..."]
        }
      ]
    }
  }
  ```
- **Color Scale & Map Rendering (Control-Room High-Contrast Ramp):**
  - Rendered on a dedicated Leaflet `heatmapPane` (`zIndex: 350`) above map tiles and below markers with centered numeric bus-count badges and clickable hex popups listing active buses.
  - `1` bus: Sky Blue (`#0EA5E9` / `#38BDF8`, fillOpacity `0.34`)
  - `2` buses: Amber (`#F59E0B` / `#FBBF24`, fillOpacity `0.44`)
  - `3+` buses: Crimson/Rose (`#F43F5E` / `#FB7185`, fillOpacity `0.56`)
- Clicking a hex cell opens a popup listing the H3 index, centroid coordinates, and all active buses currently in that cell.
