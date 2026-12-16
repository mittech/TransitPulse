# TransitPulse — UI / UX Design Specification

> **Simulation Notice:** Every screen displays a non-intrusive, unmistakable **"SIMULATED DEMO · AHMEDABAD"** operational badge in the command header and on map legends to prevent any confusion with live municipal transit operations.
>
> **Implementation Reference:** For the exact button-by-button, field-by-field, and modal reference matching the implemented Phase 2 UI, see [UI_CONTROLS_AND_ACTIONS_REFERENCE.md](file:///c:/Projects/TransitPulse/docs/UI_CONTROLS_AND_ACTIONS_REFERENCE.md).

---

## 1. Design Philosophy: Transit Control-Room Aesthetic

TransitPulse rejects generic SaaS templates (white cards with pastel gradients and decorative charts) in favor of a **high-density, telemetry-first Transit Operations Console**:

1. **Map & Telemetry First:** On operational views, the live map occupies ≥70% of the viewport; KPIs and alert triages sit in compact, high-contrast peripheral rails so dispatchers never lose spatial context.
2. **Dark-First Control Room Palette (with High-Contrast Map Mode Toggle):**
   - Base Canvas: `#0A0F1A` (Deep Slate Obsidian)
   - Elevated Panels: `#111827` with crisp `1px solid #1F2937` hairlines (no heavy drop shadows)
   - Primary Text: `#F3F4F6` | Secondary Labels: `#9CA3AF`
   - Semantic Operational Signals (strictly reserved for live state):
     - **Online / Nominal:** `#10B981` (Emerald)
     - **Warning / Overspeed:** `#F59E0B` (Amber)
     - **Critical / Route Deviation:** `#EF4444` (Crimson)
     - **Offline / Stale:** `#6B7280` (Muted Zinc)
     - **H3 Density Accent:** `#0EA5E9` → `#F59E0B` → `#EF4444`
3. **Typography:**
   - UI Sans: `Inter` (clean geometric hierarchy)
   - Telemetry & Coordinates: `JetBrains Mono` / `ui-monospace` with `font-variant-numeric: tabular-nums` so live speeds (`42.4 km/h`), timestamps (`19:20:05`), and coordinates never jitter as values update every 5 seconds.

---

## 2. Application Shell & Navigation Architecture

```text
+---------------------------------------------------------------------------------------------------+
| [TP] TransitPulse | SIMULATED DEMO: AHMEDABAD | WS: LIVE | 19/20 ONLINE | 2 OPEN ALERTS | [ADMIN] |
+--------+------------------------------------------------------------------------------------------+
| Nav    |                                                                                          |
| Rail   |                        ACTIVE WORKSPACE VIEW                                             |
|        |                                                                                          |
| Overvw |   - Overview: Operational KPI strip + Route Health Matrix + Live Alert Feed + Mini Map   |
| Live   |   - Live Map: Full-bleed Leaflet map (OSM) + Floating Layer Controls + Right Triage Rail |
| Fleet  |   - Fleet: Searchable bus table + Route/Device binding + Create/Edit modal               |
| Device |   - Devices: Hardware UID, masked key prefix, status badge, Rotate Key modal (Admin)     |
| Routes |   - Routes & Stops: 5 Ahmedabad corridors, distance, thresholds, stop sequence map         |
| Trips  |   - Trip History: Filterable trips + Planned vs. Actual GPS Breadcrumb Map Playback      |
| Alerts |   - Alerts: Triage queue (Open/Ack/Resolved), severity filter, PostGIS measured values     |
| Audit  |   - Audit Logs (ADMIN only): Forensic mutation/auth timeline with JSON detail drawer       |
+--------+------------------------------------------------------------------------------------------+
```

### Role-Adaptive UI Behavior
- **`ADMIN`:** Sees all 8 navigation items, including **Devices** key provisioning/rotation and **Audit Logs**.
- **`OPERATOR`:** Sees Overview, Live Map, Fleet, Devices (read-only), Routes, Trips, and Alerts with full Acknowledge/Resolve & Trip/Bus edit actions. Audit Logs hidden from nav.
- **`VIEWER`:** Sees read-only operational views with an unobtrusive `READ-ONLY` indicator; mutation buttons (Add Bus, Acknowledge Alert, Rotate Key) are omitted rather than rendered as confusing broken actions.

---

## 3. Key Screen Blueprints

### 3.1 Live GPS Tracking & H3 Heatmap View (Primary Workspace)
- **Full-Bleed Leaflet Canvas** centered on Ahmedabad (`23.0225, 72.5714`), zoom `12`.
- **Floating Top-Left Filter Pill:** Search bus (`BUS-TP-...`), filter by Route (`All`, `TP-101`..`TP-105`), status chips (`Online`, `Offline`, `Alerting`).
- **Floating Bottom-Left Layer Switcher:**
  - `[x] Live Buses` (directional SVG bus arrow markers rotated by `heading`, color-coded by status)
  - `[x] Route Corridors` (5 color-coded `LineString` polylines + corridor buffer visual)
  - `[ ] Stops` (toggleable stop pins to avoid clutter at low zoom)
  - `[x] H3 Density Heatmap` (Resolution 8 translucent hexagons with live count tooltip)
  - `[Map Style: Dark / OSM Standard]` (uses OpenStreetMap tiles with CSS dark-mode filter option and proper `© OpenStreetMap contributors` attribution).
- **Right Docked Triage Rail (340px collapsible):**
  - Top tab: **Active Alerts** (real-time incoming `alert:created` cards with 1-click `Acknowledge`).
  - Bottom tab: **Fleet Strip** (compact scrollable list of 20 buses sorted by alert → online → offline; clicking centers map and opens Telemetry Drawer).
- **Vehicle Telemetry Slide-Over Drawer:**
  - Displays `fleetNumber`, simulated plate, assigned route badge, connectivity pill, live `speedKmh`, `heading` compass indicator, `lat/lng`, `h3Index`, `lastSeenAt` (IST + UTC hover), active trip stats, and **"View Trip Breadcrumbs"** shortcut.

### 3.2 Overview Dashboard
- **Compact Telemetry KPI Header (5 metrics in single horizontal strip):**
  1. Fleet Connectivity (`19 / 20` Online, sparkline/bar)
  2. Active Trips (`16` In Progress)
  3. Open Alerts (`2` — split `1 Overspeed` / `1 Deviation`)
  4. Mean Fleet Speed (`34.8 km/h`)
  5. Active H3 Cells (`14` Hexes occupied)
- **Main Split Grid:**
  - **Left (60%):** Corridor Status Table (`TP-101` through `TP-105` showing route length, speed limit, online buses, avg speed, active alerts) + Mini Live Map preview linking to full Live Map.
  - **Right (40%):** Live Alert Triage Feed + Recent Operational Events.

### 3.3 Trip History & Route Replay
- Split layout: Filterable trip list on the left; interactive Leaflet replay map on the right.
- Renders planned route corridor (dashed muted line) vs. actual recorded GPS breadcrumbs (solid color-coded line with out-of-order point markers annotated if any occurred) + trip summary bar (`Distance`, `Max Speed`, `Points Recorded`, `Alerts Triggered`).
- `[ADV]` Scrubbing timeline slider with Play/Pause (`1x`, `4x`, `8x`) moving a ghost marker along historical timestamps.

### 3.4 GPS Device Key Provisioning Flow (`ADMIN`)
- Creating a device or clicking **Rotate Key** opens a focused security modal:
  - Displays the newly generated `X-Device-Id` and `X-Device-Key` **once** with a Copy button and warning: *"This credential cannot be retrieved again after closing."*
  - Table view shows only `tp_dev_a1b2****` prefix and `ACTIVE` / `REVOKED` badge.

---

## 4. Real-Time UX Resilience

- **Smooth Marker Updates:** Existing Leaflet markers update coordinates & rotation in place (`setLatLng`) rather than unmounting/remounting DOM nodes every 5 seconds.
- **Socket.IO Connection Banner:** If WebSocket disconnects, a non-blocking amber status pill (`RECONNECTING...`) appears in the top command bar; upon reconnect, the client automatically fetches `/tracking/live` and `/heatmap/live` snapshots to close any delta gap.
- **Toast Notifications:** High-severity `CRITICAL` alerts trigger a concise dismissible control-room toast with a "Locate Bus" button that pans the map straight to the incident.
