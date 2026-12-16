# TransitPulse — Complete UI Controls, Buttons & Actions Reference

> **Purpose:** Single authoritative, code-verified reference listing **every button, input, filter, toggle, drawer, modal, and interactive map control** across all TransitPulse screens—together with its **role permissions**, **backend API / WebSocket effect**, and **where changes reflect**.  
> **Source Alignment:** Verified directly against `apps/web/src/**/*` and `apps/api/src/**/*`.

---

## 1. Where Documentation Lives Across `docs/`

| Document | Focus |
| :--- | :--- |
| **`UI_CONTROLS_AND_ACTIONS_REFERENCE.md`** *(this file)* | **Every button, filter, modal, drawer, and action across all 10 UI screens** (exact labels, RBAC, API calls, and UI reflection). |
| [PROJECT_GUIDE_EXPLAINED.md](file:///c:/Projects/TransitPulse/docs/PROJECT_GUIDE_EXPLAINED.md) | Plain-language overview, setup, folder tree, end-to-end flow, page summaries, and architectural reasoning. |
| [API_EXPLAINED_GUIDE.md](file:///c:/Projects/TransitPulse/docs/API_EXPLAINED_GUIDE.md) | Every REST endpoint and Socket.IO event explained (**what**, **why**, **who**, and **DB/Redis impact**). |
| [UI_UX_DESIGN.md](file:///c:/Projects/TransitPulse/docs/UI_UX_DESIGN.md) | Phase 1 design system, control-room palette, typography, and screen blueprints. |
| [FINAL_TECHNICAL_AUDIT.md](file:///c:/Projects/TransitPulse/docs/FINAL_TECHNICAL_AUDIT.md) | Independent 18-area technical audit with verified findings and action plan. |

---

## 2. Login Screen (`LoginView.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Email` | Text Input (`email`) | Unauthenticated | Target operator/admin/viewer email address. | Sent in `POST /api/v1/auth/login`. |
| `Password` | Password Input | Unauthenticated | User password (never logged or stored in client state). | Sent in `POST /api/v1/auth/login`. |
| `Enter Operations Console` | Submit Button | Unauthenticated | Calls `POST /api/v1/auth/login`. Stores JWT access token in memory + receives `HttpOnly` refresh cookie (`tp_refresh_token`). | Loads Control Room shell; logs `AUTH_LOGIN_SUCCESS` (or `AUTH_LOGIN_FAILED` as `ANONYMOUS`) in **Audit Logs**. |
| `Admin` / `Operator` / `Viewer` (Quick Fill) | 3 Demo Buttons | Unauthenticated | Pre-fills email and password fields for assessment testing (`CONF-02` notes gating this behind an env flag for production). | Populates login inputs; does not auto-submit. |

---

## 3. Global Command Bar & Expandable Sidebar (`App.tsx`)

### 3.1 Top Command Bar
| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Last Synced` (`HH:MM:SS`) | Status Readout | All Roles | Displays timestamp of last REST snapshot or Socket.IO update. | Updates on every telemetry, alert, or manual refresh event. |
| `Force Resync` (Refresh Icon) | Icon Button | All Roles | Calls `refreshAllSnapshots()` (`GET /tracking/live`, `/routes`, `/heatmap/live`, `/alerts`, `/tracking/overview`, `/tracking/analytics`). | Re-synchronizes all live maps, KPIs, corridors, and alerts. |
| `WS: CONNECTED / DISCONNECTED` | Status Badge | All Roles | Displays Socket.IO `/realtime` connection state; shows amber reconnect banner + `Retry Now` button when disconnected. | Reflects live WebSocket health across the whole app. |
| `X/20 ONLINE` | Status Readout | All Roles | Live count of `ONLINE` buses over total active buses from `TransitContext.buses`. | Matches Overview KPIs, Fleet summary, and Heatmap count. |
| `N ALERTS` | Pill Button | All Roles | Shows count of non-resolved (`OPEN` + `ACKNOWLEDGED`) incidents; clicking navigates to **Alerts**. | Switches active workspace to **Alerts** page. |
| `API Docs` | External Link | All Roles | Opens `/api/docs` (interactive Swagger UI) in a new browser tab. | Opens OpenAPI 3.0 documentation. |
| `Role Badge` (`ADMIN`/`OPERATOR`/`VIEWER`) | Status Pill | All Roles | Shows active RBAC role from verified profile. | Determines visible tabs and mutation buttons. |
| `Open / Close Navigation Menu` (Mobile Hamburger) | Icon Button | `< 768px` viewports | Toggles the responsive left sidebar overlay drawer with a header-safe (`top-12`) backdrop. | Shows/hides navigation tabs cleanly without squeezing map layouts. |
| `Sign out` (LogOut Icon) | Icon Button | All Roles | Calls `POST /api/v1/auth/logout`, clears in-memory JWT & `HttpOnly` cookie, revokes refresh token family in PostgreSQL & Redis, and resets browser URL path via `replaceState` to `/`. | Returns to Login screen at `/` (`http://localhost:5173/`); writes `AUTH_LOGOUT` to **Audit Logs**. |

### 3.2 Expandable Left Sidebar & Browser History URLs
Every tab synchronizes with the History API (`pushState`/`popstate`) so Browser **Back**/**Forward** and deep links (`/overview`, `/live`, `/fleet`, `/devices`, `/routes`, `/trips`, `/alerts`, `/audit`) work directly; reloading preserves the session cleanly via single-flight `/auth/refresh` deduplication, and signing out resets the path to `/`.

| Navigation Button | Who Sees It | Target Screen |
| :--- | :--- | :--- |
| `Overview` | All Roles | `OverviewPage` |
| `Live Tracking` | All Roles | `LiveTrackingPage` (default landing view) |
| `Fleet` | All Roles | `FleetPage` |
| `GPS Devices` | All Roles | `DevicesPage` |
| `Routes & Stops` | All Roles | `RoutesPage` |
| `Trip History` | All Roles | `TripsPage` |
| `Alerts` (with active badge) | All Roles | `AlertsPage` |
| `Audit Logs` | `ADMIN` only | `AuditLogsPage` |
| `Collapse` / `Expand` | All Roles | Toggles sidebar width (`w-48` ↔ `w-16` icon rail). |

---

## 4. Overview Dashboard (`OverviewPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| **6 KPI Cards** (`Total Fleet`, `Online Buses`, `Offline Buses`, `Active Incidents`, `Mean Fleet Speed`, `Active H3 Hexes`) | Read-Only Metrics | All Roles | Derived live from `TransitContext` (`buses`, `alerts`, `heatmapCells`, `overview`). | Updates in real time on every Socket.IO event. |
| **Fleet Health Distribution Bar** | Visual Bar | All Roles | Splits fleet into **Nominal Online**, **Alerting Online**, and **Offline**. | Updates live as alerts open/resolve or buses go offline. |
| **Stored Telemetry Trend (Last 60m)** | Bar Chart | All Roles | Renders real 5-minute PostgreSQL buckets from `GET /api/v1/tracking/analytics?minutes=60` (hover tooltip shows avg/max speed, sample count, alerts). | Refreshes on load and every 30s. |
| **Corridor Health Matrix** | Table | All Roles | Live `TP-101`–`TP-105` length, `Online / Total`, and mean speed. | Synced live with `TransitContext.buses`. |
| `Open Full Live Tracking →` | Action Link | All Roles | Navigates to **Live Tracking** page. | Switches active view to `LiveTrackingPage`. |
| **Live Spatial Preview** (Click bus marker) | Map Click | All Roles | Sets `selectedBusId` and navigates to **Live Tracking** centered on that bus with drawer open. | Opens `LiveTrackingPage` + `BusTelemetryDrawer`. |
| **Fleet # Link** (in Active Incident Triage) | Link Button | All Roles | Selects that bus and opens it in **Live Tracking**. | Opens `LiveTrackingPage` + `BusTelemetryDrawer`. |
| `Acknowledge` (on `OPEN` incident) | Action Button | `ADMIN`, `OPERATOR` | Calls `PATCH /api/v1/alerts/:id/acknowledge`, emits `alert:updated` via Socket.IO, logs `ALERT_ACKNOWLEDGED`. | Incident flips to `ACKNOWLEDGED` across **Overview**, **Live Tracking**, **Alerts**, and **Audit Logs**. |

---

## 5. Live Tracking & H3 Heatmap (`LiveTrackingPage.tsx`, `LiveMapCanvas.tsx`, `BusTelemetryDrawer.tsx`)

### 5.1 Floating Top Filter & Camera Action Bar
| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Search bus or route...` | Text Input | All Roles | Client-side filter on `fleetNumber` and `routeCode`. | Filters visible map bus markers and right **Fleet Strip**. |
| `All 5 Corridors` | Select Dropdown | All Roles | Filters by `routeId` (`All` or `TP-101`..`TP-105`). | Filters map bus markers, route polylines/stops, and **Fleet Strip**. |
| `ALL \| ONLINE \| OFFLINE` | 3-State Toggle | All Roles | Filters vehicles by live connectivity status. | Filters map bus markers and **Fleet Strip**. |
| `Fit Fleet` | Action Button | All Roles | Triggers Leaflet `fitBounds()` around all currently filtered buses. | Pans and zooms map camera immediately. |
| `Follow` / `Following` | Toggle Button | All Roles (when bus selected) | Enables `autoFollowSelected` so `map.panTo()` tracks the selected bus on every 5s `bus:telemetry` update. | Keeps selected bus centered on map until toggled off or drawer closed. |
| `Fullscreen` | Icon Button | All Roles | Calls `requestFullscreen()` / `exitFullscreen()` on the Live Tracking container. | Expands/restores map workspace. |

### 5.2 Floating Bottom-Left Layer Switcher & Legend
| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Dark` / `OSM` | Map Theme Toggle | All Roles | Toggles `.tp-map-dark` CSS inversion filter on OSM tile pane. | Switches map tiles between dark control-room look and standard OSM colors. |
| `Live Buses` | Checkbox | All Roles | Shows/hides rotating directional bus markers (`ONLINE` green, `SPD` amber, `DEV` rose, `OFF` gray). | Toggles `busLayer` on map. |
| `H3 Heatmap` | Checkbox | All Roles | Shows/hides Resolution 8 H3 density hexagons + centered numeric count badges. | Toggles `heatmapLayer` (`heatmapPane` zIndex 350). |
| `Corridors` | Checkbox | All Roles | Shows/hides the 5 color-coded PostGIS `LineString` routes. | Toggles `routesLayer`. |
| `Stops` | Checkbox | All Roles | Shows/hides numbered stop markers along visible routes. | Toggles `stopsLayer`. |

### 5.3 Map Interactions, Right Triage Rail & Vehicle Drawer
| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| **Click H3 Hexagon** | Map Polygon Click | All Roles | Opens Leaflet popup showing H3 cell ID, active bus count, centroid coords, and buses inside that hex. | Displays hex inspection popup on map. |
| **Click Bus Marker** or **Fleet Strip Row** | Click | All Roles | Sets `selectedBusId`, pans map to bus, fetches `GET /api/v1/tracking/buses/:busId`, opens `BusTelemetryDrawer`. | Opens right-side Telemetry Drawer with speed, heading, route, coords, H3 ID, device UID, active trip stats, and recent alerts. |
| **Fleet # Link** / `Acknowledge` (Active Incidents rail) | Button | All Roles / `ADMIN`, `OPERATOR` | Centers map on bus / calls `PATCH /api/v1/alerts/:id/acknowledge`. | Updates map selection or transitions alert to `ACKNOWLEDGED`. |
| `View Trip History & Replay` (in Drawer) | Action Button | All Roles | Navigates to **Trip History** filtered to `selectedBusId`. | Opens `TripsPage` pre-filtered for that bus. |
| `Close` (`X` in Drawer) | Icon Button | All Roles | Clears `selectedBusId` and turns off `Follow`. | Closes `BusTelemetryDrawer`. |

---

## 6. Fleet Management (`FleetPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Search` / `Route` / `Connectivity` Filters | Inputs | All Roles | Filters bus table and resets pagination to page 1. | Updates visible rows in Fleet table. |
| `Fleet #` / `Status` / `Connectivity` Column Headers | Sort Buttons | All Roles | Toggles ascending/descending client-side sort. | Reorders table rows. |
| `Refresh` (Icon Button) | Button | All Roles | Calls paginated `fetchAllBuses()` (`GET /api/v1/buses?limit=100&page=...`) overlaid with Redis `tp:buses:online` + live `TransitContext`. | Reloads complete fleet inventory even when total/retired buses exceed `100`. |
| `Add Bus` | Primary Button | `ADMIN`, `OPERATOR` | Opens Create Bus modal (`fleetNumber`, `registrationPlate`, `model`, `capacity`, `assignedRouteId`, `operationalStatus`). | `Save Bus` calls `POST /api/v1/buses`, logs `BUS_CREATED`, refreshes fleet & live snapshots. |
| **Click Table Row** | Row Click | All Roles | Opens right-side **Bus Detail Drawer** (model, capacity, route, device, connectivity, last speed, last seen). | Displays full bus summary; `X` closes drawer. |
| `Edit` (Row Button) | Button | `ADMIN`, `OPERATOR` | Opens Edit Bus modal; `Save Bus` calls `PATCH /api/v1/buses/:id`, invalidates `tp:device:auth:{deviceUid}` in Redis, logs `BUS_UPDATED`. | Reflects in **Fleet**, **Overview**, **Routes**, **Live Tracking**, and **Audit Logs**. |
| `Retire` (Row Button) | Danger Button | `ADMIN` only | Opens `ConfirmDialog`; confirming calls `DELETE /api/v1/buses/:id` (`operationalStatus = 'RETIRED'`), deletes `tp:bus:ttl:{busId}`, invokes `mark_bus_offline.lua`, emits `bus:offline` & `heatmap:update`, clears device auth cache, and logs `BUS_RETIRED`. | Immediately removes bus from live online counts & H3 heatmap, rejects future device ingestion (`409`), logs in **Audit Logs**. |
| `Prev` / `Next` | Pagination | All Roles | Navigates 10-row table pages. | Updates visible slice of buses. |

---

## 7. GPS Device Management (`DevicesPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Search` / `Status` Filters & `Device UID` Sort | Inputs / Sort | All Roles | Filters by UID/bus or `ACTIVE`/`SUSPENDED`/`REVOKED` and sorts UID ascending/descending. | Updates visible device rows. |
| `Refresh` | Icon Button | All Roles | Re-fetches `GET /api/v1/devices` and paginated `fetchAllBuses()` (excluding `RETIRED` buses from the `Bind to Bus` selector). | Syncs latest heartbeats and statuses. |
| `Provision Device` | Primary Button | `ADMIN` only | Opens modal (`deviceUid`, optional unbound `busId`); `Generate Key` calls `POST /api/v1/devices`, logs `DEVICE_PROVISIONED`. | Opens **One-Time Device Credential Modal** showing `X-Device-Id` and `X-Device-Key` once. |
| **Click Device Row** | Row Click | All Roles | Opens **Device Details Drawer** (`status`, `bus`, `firmwareVersion`, `lastHeartbeatAt`). | Displays device metadata; `X` closes drawer. |
| `Rotate Key` | Action Button | `ADMIN` only | Opens `ConfirmDialog`; confirming calls `POST /api/v1/devices/:id/rotate-key`, deletes Redis `tp:device:auth:{deviceUid}` immediately, logs `DEVICE_KEY_ROTATED`. | Immediately rejects old device key (`401`) and displays new key once in modal. |
| `Suspend` / `Activate` | Action Button | `ADMIN` only | Opens `ConfirmDialog`; confirming calls `PATCH /api/v1/devices/:id` (`SUSPENDED` or `ACTIVE`), deletes Redis auth cache, logs `DEVICE_UPDATED`. | Suspended devices receive `403` on ingestion immediately until reactivated. |
| `Copy Key` / `I Have Stored It` (One-Time Modal) | Modal Buttons | `ADMIN` only | Copies `apiKey` to clipboard / closes one-time modal (key cannot be retrieved again). | Closes credential modal. |
| `Prev` / `Next` | Pagination | All Roles | Pages through 10 devices per page. | Updates visible rows. |

---

## 8. Routes & Stops (`RoutesPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Show Deviation Corridor Buffer` | Checkbox | All Roles | Toggles translucent corridor buffer band around the selected route polyline. | Updates `LiveMapCanvas` buffer layer. |
| **Route Card** (`TP-101`..`TP-105`) | Select Card | All Roles | Selects `activeRoute`, filters map to that corridor + numbered stops (`1..N`) + `START`/`END` badges, populates threshold inputs. | Updates map view, stop sequence list, and rule editor. |
| `Max Speed (km/h)` & `Deviation (m)` + `Update Rules` | Form & Submit | `ADMIN`, `OPERATOR` | Validates bounds (`10–140 km/h`, `20–2000 m`), calls `PATCH /api/v1/routes/:id`, logs `ROUTE_UPDATED`, refreshes snapshots. | Updates route thresholds in PostgreSQL and **Routes** / **Overview** cards. |

---

## 9. Trip History & Breadcrumb Replay (`TripsPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Bus` / `Route` / `Status` Filters | 3 Select Dropdowns | All Roles | Filters trip list server-side via `GET /api/v1/trips?busId=&routeId=&status=` (`IN_PROGRESS`, `COMPLETED`, `CANCELLED`). | Updates matching trips immediately. |
| `Refresh` | Icon Button | All Roles | Calls `GET /api/v1/trips` with active Bus, Route, and Status filters (pre-filled with `busId` if opened from a bus drawer). | Reloads trip list. |
| **Trip List Item** | Select Button | All Roles | Sets `selectedTripId`, fetches `GET /api/v1/trips/:id/telemetry`, draws dashed planned corridor + solid actual segments (omitting invalid teleportation gaps) + amber out-of-order points. | Updates trip summary bar (`duration`, `km`, `maxSpeed`, `gaps omitted`) and fits map bounds. |
| `Replay` / `Pause` | Playback Button | All Roles | Animates green cursor marker chronologically through recorded points at selected speed. | Moves cursor marker and updates live timestamp/speed readout. |
| `Reset` (RotateCcw Icon) | Icon Button | All Roles | Pauses playback and resets cursor to index `0`. | Moves marker back to trip start. |
| `1x \| 2x \| 4x \| 8x` | Speed Selector | All Roles | Adjusts replay timer interval (`500ms / speed`). | Changes replay playback speed immediately. |
| **Timeline Range Slider** | Range Input | All Roles | Scrubs `cursorIndex` manually to any recorded telemetry point. | Moves green cursor marker and updates timestamp/speed readout. |

---

## 10. Alerts & Incidents (`AlertsPage.tsx`)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| **5 Summary Cards** (`Open`, `Acknowledged`, `Resolved`, `Active Critical`, `Active Warning`) | Read-Only Counts | All Roles | Populated from `GET /api/v1/alerts` `meta.summary`. | Updates on filter refresh or triage actions. |
| `Bus` / `Type` / `Severity` / `Status` / `From` / `To` | Filters | All Roles | Sends server-side query params to `GET /api/v1/alerts` and resets to page 1. | Updates paginated incident table. |
| `Refresh` | Icon Button | All Roles | Re-queries `GET /api/v1/alerts`. | Reloads latest incident counts (`×Occurrences`, `AUTO` badge). |
| `Ack` (on `OPEN` row) | Action Button | `ADMIN`, `OPERATOR` | Calls `PATCH /api/v1/alerts/:id/acknowledge`, broadcasts `alert:updated`, logs `ALERT_ACKNOWLEDGED`. | Updates row & summary, plus **Overview** and **Live Tracking** alert feeds. |
| `Resolve` (on non-`RESOLVED` row) | Action Button | `ADMIN`, `OPERATOR` | Opens **Resolve Incident Modal** with `Resolution Note` textarea (`maxLength=500`). `Confirm Resolution` calls `PATCH /api/v1/alerts/:id/resolve`, broadcasts `alert:updated`, logs `ALERT_RESOLVED`. | Marks `RESOLVED`, removes from active feeds on **Overview** and **Live Tracking**. |
| `Prev` / `Next` | Pagination | All Roles | Server-side page navigation (`25` incidents per page). | Fetches next/previous page from API. |

---

## 11. Audit Logs (`AuditLogsPage.tsx` — `ADMIN` Only)

| Control / Element | Type | Who Sees It | Exact Behavior & Side Effect | Where It Reflects |
| :--- | :--- | :--- | :--- | :--- |
| `Filter action` / `Resource` / `From` / `To` | Filters | `ADMIN` only | Sends server-side query params to `GET /api/v1/audit-logs` (`OPERATOR`/`VIEWER` receive `403` from API and do not see nav tab). | Updates audit table rows. |
| `Refresh` | Icon Button | `ADMIN` only | Re-queries `GET /api/v1/audit-logs`. | Displays latest auth and mutation events. |
| **Click Audit Row** | Row Click | `ADMIN` only | Opens right-side **Audit Detail Drawer** showing actor, role, resource ID, IP, `X-Request-Id`, and redacted JSON `metadata`. | Displays formatted JSON; `X` closes drawer. |
| `Prev` / `Next` | Pagination | `ADMIN` only | Server-side page navigation (`25` audit records per page). | Fetches next/previous page from API. |
