# TransitPulse — QA Bug Report & Resolution Summary

All defects `BUG-001` through `BUG-014` were observed directly during Phase 2 manual execution and Phase 4/5 Playwright automation (`BUG-015` was identified and resolved during post-fix multi-browser regression verification). All 15 defects are now **RESOLVED** and verified by `npm run build` (all 4 workspaces), `npm test` (6 Vitest files / 19 tests passed), and Playwright E2E (`115 passed, 4 intentional skips, 0 failed` across `chromium`, `firefox`, `webkit`, `mobile-chrome`, and `tablet`; sequential smoke run `65 passed, 0 failed`).

## Resolution Summary Table

| Bug ID | Severity | Resolution Status | Implemented Fix & Verification Reference |
| --- | --- | --- | --- |
| `BUG-001` | Blocker | **RESOLVED** | Deduplicated `refreshSession()` behind a shared single-flight `refreshInFlight` promise in `apps/web/src/api/client.ts`. Verified by `auth.spec.ts` reload test across all 5 browser projects. |
| `BUG-002` | Critical | **RESOLVED** | Added cross-package duck-typed `ZodError` check (`err.name === 'ZodError' && Array.isArray(err.issues)`) in `apps/api/src/common/middleware/error-handler.ts` returning HTTP `400 VALIDATION_ERROR`. Verified by `api/ingest.api.spec.ts` and Vitest `tracking.ingest.test.ts`. |
| `BUG-003` | Major | **RESOLVED** | Added viewport-aware sidebar defaults, header-safe mobile drawer backdrop (`top-12`), accessible `aria-label` navigation items in `apps/web/src/App.tsx`, and compact scrollable mobile overlays in `apps/web/src/pages/LiveTrackingPage.tsx`. Verified by `responsive.spec.ts` on `mobile-chrome` (`390x844`) and `tablet` (`768x1024`). |
| `BUG-004` | Major | **RESOLVED** | Replaced invalid Tailwind v3 `bg-[#0B1220]/92` with valid `bg-[#0B1220]/95` on Live Tracking floating panels (`apps/web/src/pages/LiveTrackingPage.tsx`). Verified by `live-tracking.spec.ts` Dark/OSM toggle checks. |
| `BUG-005` | Major | **RESOLVED** | In `DELETE /api/v1/buses/:id` (`apps/api/src/modules/fleet/fleet.router.ts`, wired via `apps/api/src/app.ts`), deleted `keys.busTtl(retired.id)` and invoked `lua.markBusOffline(...)` plus `BUS_OFFLINE` and `HEATMAP_UPDATE` broadcasts immediately on retirement. Verified by `simulator.and.consistency.test.ts`. |
| `BUG-006` | Major | **RESOLVED** | Updated H3 polygons and density count badges in place keyed by `h3Index` in `apps/web/src/components/LiveMapCanvas.tsx` with dynamic `busesRef` popup callbacks, preventing 5-second layer teardown during interaction. Verified by `live-tracking.spec.ts` and `realtime.spec.ts`. |
| `BUG-007` | Major | **RESOLVED** | Added explicit `htmlFor`/`id`/`name` associations and accessible names across `LoginView.tsx`, `FleetPage.tsx`, `DevicesPage.tsx`, `RoutesPage.tsx`, `TripsPage.tsx`, `AlertsPage.tsx`, and `AuditLogsPage.tsx`. Verified by `@axe-core/playwright` (`a11y.spec.ts`). |
| `BUG-008` | Major | **RESOLVED** | Mapped `body-parser` `entity.too.large` / `status === 413` to HTTP `413 PAYLOAD_TOO_LARGE` in `apps/api/src/common/middleware/error-handler.ts`. Verified by `tracking.ingest.test.ts` and `api/ingest.api.spec.ts`. |
| `BUG-009` | Minor | **RESOLVED** | Added Bus, Route, and Status filter dropdowns wired to `/api/v1/trips` in `apps/web/src/pages/TripsPage.tsx`. Verified by `trips.spec.ts`. |
| `BUG-010` | Minor | **RESOLVED** | Synchronized `activeNav` state with History API (`pushState`/`popstate`) in `apps/web/src/App.tsx`, and added an `authReady`-guarded `replaceState` reset to `/` on logout (verified via `tests/e2e/auth.spec.ts` across all 5 browsers: `/trips` → `/` on sign-out). |
| `BUG-011` | Minor | **RESOLVED** | Excluded `RETIRED` buses from the unbound selector in `apps/web/src/pages/DevicesPage.tsx` (`!b.device && b.operationalStatus !== 'RETIRED'`). Verified by `devices.spec.ts`. |
| `BUG-012` | Minor | **RESOLVED** | Reset navigation state on logout/login in `apps/web/src/App.tsx`, fixed Overview 5-minute trend bar scaling (`apps/web/src/pages/OverviewPage.tsx`), and added request-sequence cancellation in `apps/web/src/pages/AlertsPage.tsx` (`alerts.spec.ts`). |
| `BUG-013` | Minor | **RESOLVED** | Replaced low-contrast `text-slate-500` with `text-slate-400`, darkened primary `sky-600` buttons to `bg-sky-700 hover:bg-sky-800` (fixing sticky touch hover contrast in `FleetPage.tsx`), raised Leaflet attribution link contrast in `apps/web/src/index.css`, and updated offline marker badge hex `#94A3B8` in `LiveMapCanvas.tsx`. Verified `0` WCAG 2.0 AA violations in `a11y.spec.ts` across all 5 projects. |
| `BUG-014` | Minor | **RESOLVED** | Added `aria-label` on filter `<select>` and range slider inputs plus `tabIndex={0}` on scrollable Audit Logs table region (`AuditLogsPage.tsx`). Verified `0` violations in `a11y.spec.ts`. |
| `BUG-015` | Major | **RESOLVED** | Added shared `fetchAllBuses<T>()` pagination helper in `apps/web/src/api/client.ts` and adopted it in `FleetPage.tsx` and `DevicesPage.tsx` so bus counts exceeding `GET /api/v1/buses` page max `100` (including retired records) load completely without truncating newly added or searched vehicles. Verified by `fleet.spec.ts` across all 5 browser projects. |

---

> Original Phase 2/3 Defect Details Below (Retained for Audit Traceability)

---

### BUG-001 — Browser Page Reload (`F5`) Triggers Refresh Reuse Detection & Logs User Out
- **Severity:** Blocker
- **Priority:** P0
- **Module:** Auth / Frontend Session Management
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173` (`React 18 StrictMode`), API (`http://localhost:4000`), Test Case `TC-099`
- **Steps to Reproduce:**
  1. Sign in as `admin@transitpulse.local` / `Admin@Transit2026!`.
  2. Confirm Control Room loads (`WS: CONNECTED`).
  3. Reload the browser page (`F5`).
- **Expected Result:** Session silently restores via `httpOnly` `tp_refresh_token` cookie and stays logged in.
- **Actual Result:** React 18 `StrictMode` mounts `TransitProvider` (`apps/web/src/context/TransitContext.tsx`) twice, firing **two concurrent `POST /api/v1/auth/refresh`** calls from `refreshSession()`. Request 1 succeeds (`200`) and rotates the token; Request 2 fails atomic reuse check (`401 TOKEN_REUSE_DETECTED`), revokes the entire token family, clears auth state, and redirects the user back to **Operator Sign-In**.
- **Log / Evidence Reference:** Chrome Network log (`reqid=129` `200 OK`, `reqid=130` `401 TOKEN_REUSE_DETECTED`) and Audit Logs showing `AUTH_REFRESH_REUSE_DETECTED` (`audit-logs.png`).
- **Suggested Fix:** Deduplicate `refreshSession()` in `apps/web/src/api/client.ts` using a module-level single-flight `refreshInFlight` promise (the same pattern `apiFetch` already uses) and add a `StrictMode` mount guard/cleanup.

---

### BUG-002 — Out-of-Range Telemetry Validation (`latitude: 91`, `speedKmh: 181`) Returns HTTP `500` on `dev:api`
- **Severity:** Critical
- **Priority:** P1
- **Module:** Telemetry Ingestion API (`POST /api/v1/telemetry/ingest`)
- **Environment:** Express API (`npm run dev:api` / `tsx watch`), `http://localhost:4000`, Test Case `TC-089`
- **Steps to Reproduce:**
  1. Send `POST /api/v1/telemetry/ingest` with valid `X-Device-Id` / `X-Device-Key` headers.
  2. Set `latitude: 91` (or `speedKmh: 181`) in the JSON payload.
- **Expected Result:** HTTP `400 Bad Request` (`VALIDATION_ERROR`) detailing invalid field bounds.
- **Actual Result:** API logs an unhandled error and returns HTTP **`500 INTERNAL_SERVER_ERROR`**:
  `{"error":{"code":"INTERNAL_SERVER_ERROR","message":"An unexpected internal error occurred.","requestId":"req_1b145831-d5c6-4b72-ab4f-edb74aad902a"}}`.
  Under `tsx watch`, `TelemetryIngestSchema` imported from compiled `@transitpulse/shared` throws a `ZodError` from a separate module realm than `apps/api`'s `ZodError` import, so `err instanceof ZodError` in `apps/api/src/common/middleware/error-handler.ts:22` evaluates to `false` (note: Vitest masks this by unifying modules).
- **Log / Evidence Reference:** Direct `fetch` reproduction against `127.0.0.1:4000` (`BAD_LAT: 500`, `lat91=500, spd181=500`).
- **Suggested Fix:** Update `error-handler.ts` to detect Zod errors safely across package boundaries: `if (err instanceof ZodError || (err instanceof Error && err.name === 'ZodError' && Array.isArray((err as { issues?: unknown[] }).issues)))`.

---

### BUG-003 — Mobile (`390x844`) & Tablet (`768x1024`) Layouts Squeeze Map and Clip `LAYERS` Panel
- **Severity:** Major
- **Priority:** P1
- **Module:** Control Room Shell & Live Tracking Responsive Layout
- **Environment:** Chrome (`qa-phase2`) at `390x844` and `768x1024`, Test Cases `TC-103`, `TC-104`
- **Steps to Reproduce:**
  1. Log in as Viewer or Admin and navigate to **Live Tracking**.
  2. Resize viewport to `390x844` (mobile) or `768x1024` (tablet).
- **Expected Result:** Navigation collapses into a responsive drawer/menu on small viewports, map occupies full width, and floating panels fit cleanly without clipping.
- **Actual Result:**
  - At `390x844`: Sidebar remains expanded (~145px wide), squeezing the map canvas to ~245px; top filter bar stacks vertically and truncates `"Search bus or route.."`; bottom-left `LAYERS` overlay clips vertically over the Leaflet attribution bar (`Online · SPD · DEV · Offline` cut off); header drops `20/20 ONLINE` and `API Docs`.
  - At `768x1024`: Expanded sidebar leaves ~580px for Live Tracking and hides/pushes the right Fleet Strip / Incidents panel.
- **Screenshot Reference:** [`mobile-390x844.png`](file:///c:/Projects/TransitPulse/docs/qa/screenshots/mobile-390x844.png), [`tablet-768x1024.png`](file:///c:/Projects/TransitPulse/docs/qa/screenshots/tablet-768x1024.png)
- **Suggested Fix:** Auto-collapse/overlay the sidebar below `md`/`lg` (`< 768px` drawer toggle button), compact mobile filter bar into a collapsible popover, and add `max-h-[45vh] overflow-y-auto` on floating map panels.

---

### BUG-004 — Light `OSM` Mode `LAYERS` Panel Has Transparent Background, Making Labels Unreadable
- **Severity:** Major
- **Priority:** P1
- **Module:** Live Tracking Map Overlay (`LiveTrackingPage.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`, `1920x1080`, Test Case `TC-037`
- **Steps to Reproduce:**
  1. Open **Live Tracking** (defaults to `Dark` mode).
  2. Click the **`Dark`** toggle button in the bottom-left `LAYERS` panel to switch to light **`OSM`** tiles.
- **Expected Result:** Floating `LAYERS` and top filter cards retain dark semi-opaque backgrounds (`>= 90%` opacity) so white/slate labels remain legible over light street tiles.
- **Actual Result:** `LiveTrackingPage.tsx` uses invalid Tailwind v3 opacity modifier `bg-[#0B1220]/92` (`92` is not in Tailwind's default opacity scale without arbitrary `/[0.92]`). Tailwind omits the background color class completely, leaving white/slate checkbox labels (`Live Buses`, `Corridors`, `Stops`, `H3 Res-8 Density`) sitting on a transparent blurred pane over bright OSM tiles.
- **Screenshot Reference:** [`live-tracking-osm.png`](file:///c:/Projects/TransitPulse/docs/qa/screenshots/live-tracking-osm.png) (bottom-left `LAYERS` box).
- **Suggested Fix:** Replace `bg-[#0B1220]/92` with valid Tailwind syntax `bg-[#0B1220]/90` or `bg-[#0B1220]/[0.92]` on both floating overlays in `apps/web/src/pages/LiveTrackingPage.tsx`.

---

### BUG-005 — Retiring an Active Bus Causes Temporary Online Count Drift Between Endpoints and H3 Heatmap
- **Severity:** Major
- **Priority:** P1
- **Module:** Fleet Retirement (`DELETE /api/v1/buses/:id`) & Redis H3 State
- **Environment:** API (`http://localhost:4000`), Redis 7.4, Test Case `TC-026`
- **Steps to Reproduce:**
  1. Ingest a valid ping for an active bus so it enters Redis `buses:online` and increments `h3:res8:counts`.
  2. Immediately retire that bus via `DELETE /api/v1/buses/:id`.
  3. Query `/api/v1/tracking/live`, `/api/v1/tracking/overview`, `/api/v1/buses`, `/api/v1/routes`, and `/api/v1/heatmap/live` within 20 seconds.
- **Expected Result:** All 5 endpoints agree immediately (`online = 20`, heatmap cell total = `20`).
- **Actual Result:** `/tracking/live`, `/tracking/overview`, `/buses`, and `/routes` report `20`, while `/heatmap/live` still sums `21` until the retired bus's `20s` TTL expires and `OfflineSweeper` executes `markBusOffline`.
- **Log / Evidence Reference:** Phase 2 live API check `TC-026`: `live=20, overview=20, fleet=20, routes=20, heat=21`.
- **Suggested Fix:** Inside `DELETE /api/v1/buses/:id` (`apps/api/src/modules/fleet/fleet.router.ts`), invoke the `markBusOffline` Lua script and broadcast `BUS_OFFLINE` / `HEATMAP_UPDATE` immediately upon bus retirement.

---

### BUG-006 — H3 Heatmap Hexagons & Count Badges Fail Interactive Clicks During 5s Live Updates
- **Severity:** Major
- **Priority:** P2
- **Module:** Live Tracking H3 Overlay (`LiveMapCanvas.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`, Test Case `TC-034`
- **Steps to Reproduce:**
  1. Open **Live Tracking** with **H3 Heatmap** enabled while simulator streams every 5 seconds.
  2. Hover/click an H3 density badge (`1` / `2`) or polygon interior to open its cell popup.
- **Expected Result:** Clicking an H3 hexagon opens its density popup showing H3 index, count, and active buses reliably.
- **Actual Result:** Click targets detach or time out (`element did not become interactive` / `no longer exists`) because `LiveMapCanvas` clears and re-creates every `L.polygon` and `L.marker` whenever `buses` or `heatmapCells` updates every 5 seconds, and bus marker overlays sit above `heatmapPane`.
- **Log / Evidence Reference:** Chrome DevTools interactive click failures on `button "1"` / `"2"` and SVG hexagon elements during `TC-034`.
- **Suggested Fix:** Update existing H3 polygons/badges in place keyed by `h3Index` instead of calling `heatLayer.clearLayers()` on every `buses` tick (separate `buses` popup content generation from layer creation or read active buses on `popupopen`).

---

### BUG-007 — Login & Form Controls Lack Associated `<label>` (`htmlFor`/`id`) and `name` Attributes
- **Severity:** Major
- **Priority:** P2
- **Module:** Accessibility / Forms (`LoginView.tsx` and App Filter/Modal Inputs)
- **Environment:** Chrome (`qa-phase2`), DevTools Accessibility Issues panel, Test Case `TC-098`
- **Steps to Reproduce:**
  1. Open Login view (`http://localhost:5173`) and inspect Accessibility tree / DevTools Issues.
  2. Navigate through Overview, Live Tracking, and Fleet/Devices forms.
- **Expected Result:** Every form field has a programmatically associated `<label htmlFor="...">` (or `aria-label`), `id`, and `name`.
- **Actual Result:** Chrome DevTools flags `No label associated with a form field` (`count: 2` on Login, `count: 4` inside app views) and `A form field element should have an id or name attribute` (up to `24` elements across filter inputs and forms). Screen readers only see placeholders (`"operator@transitpulse.local"`, `"••••••••••••"`).
- **Log / Evidence Reference:** Chrome DevTools Issues panel during `TC-098` (`login-page.png`).
- **Suggested Fix:** Add matching `id`/`name`/`htmlFor` attributes (and `autoComplete="email"` / `"current-password"`) on `LoginView.tsx` and all page filter/modal form fields.

---

### BUG-008 — Oversized JSON Payload (>100kb) Returns HTTP `500` Instead of `413 Payload Too Large`
- **Severity:** Major
- **Priority:** P2
- **Module:** Express Global Error Handler / Ingestion Edge (`error-handler.ts`)
- **Environment:** Express API (`http://localhost:4000`), Test Case `TC-090`
- **Steps to Reproduce:**
  1. Send `POST /api/v1/telemetry/ingest` with a `105KB` JSON payload (`> 100kb` `express.json({ limit: '100kb' })`).
- **Expected Result:** HTTP `413 Payload Too Large` with structured JSON error.
- **Actual Result:** `body-parser` throws `PayloadTooLargeError` (`type: 'entity.too.large'`, `status: 413`), which is unhandled by `apps/api/src/common/middleware/error-handler.ts`, returning HTTP **`500 INTERNAL_SERVER_ERROR`**.
- **Log / Evidence Reference:** Live API check `TC-090`: `payload105kb=500`.
- **Suggested Fix:** In `error-handler.ts`, inspect Express/body-parser `type === 'entity.too.large'` or `status === 413` and return `413 PAYLOAD_TOO_LARGE`.

---

### BUG-009 — Trip History UI Missing Filter Controls Supported by Backend API
- **Severity:** Minor
- **Priority:** P2
- **Module:** Trip History (`TripsPage.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`, Test Case `TC-062`
- **Steps to Reproduce:**
  1. Navigate to **Trip History**.
  2. Attempt to filter trips by Bus, Route (`TP-101`), or Status (`COMPLETED` / `IN_PROGRESS`).
- **Expected Result:** UI provides Bus, Corridor, and Status filter controls backed by `GET /api/v1/trips?busId=&routeId=&status=`.
- **Actual Result:** Only a `Refresh trips` button and trip list are rendered; users must visually scan or paginate through unsorted/mixed trips manually. (Also replay speed buttons offer `1x/2x/4x/8x`, not `5x`/`10x`.)
- **Screenshot Reference:** [`trips.png`](file:///c:/Projects/TransitPulse/docs/qa/screenshots/trips.png)
- **Suggested Fix:** Add Bus, Route, and Trip Status filter dropdowns in `apps/web/src/pages/TripsPage.tsx` wired to `/api/v1/trips` query parameters.

---

### BUG-010 — Browser Back Button Exits Application Instead of Navigating Between Views
- **Severity:** Minor
- **Priority:** P2
- **Module:** SPA Navigation (`App.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`, Test Case `TC-100`
- **Steps to Reproduce:**
  1. Navigate across tabs: Overview → Live Tracking → Alerts → Audit Logs.
  2. Click the browser **Back** button.
- **Expected Result:** Browser Back returns to the previous control-room section (Alerts), preserving URL deep-links.
- **Actual Result:** Because `App.tsx` stores `activeNav` in React `useState` without updating `window.location` or `history.pushState`, clicking Back immediately leaves the application (`about:blank`); pressing Forward reloads `/` and compounds the `StrictMode` `/auth/refresh` issue.
- **Log / Evidence Reference:** Chrome navigation log during `TC-100`.
- **Suggested Fix:** Adopt React Router (or sync `activeNav` with URL hash/History API `pushState`/`popstate`).

---

### BUG-011 — Retired Buses Remain Selectable in GPS Devices `Bind to Bus` Dropdown
- **Severity:** Minor
- **Priority:** P3
- **Module:** GPS Devices (`DevicesPage.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`
- **Steps to Reproduce:**
  1. Retire a bus (e.g., `E2E-MAN-1`) on **Fleet**.
  2. Navigate to **GPS Devices** and open the `Bind to Bus` dropdown when registering/editing a device.
- **Expected Result:** Retired buses (`operationalStatus === 'RETIRED'`) are excluded (or clearly disabled/separated) from active device pairing.
- **Actual Result:** `E2E-MAN-1` (`RETIRED`) appears alongside active buses as a selectable option, even though pairing it rejects device ingestion with `409 DEVICE_UNBOUND`.
- **Log / Evidence Reference:** Exploratory QA check in GPS Devices (`devices.png`).
- **Suggested Fix:** Filter `buses.filter((b) => b.operationalStatus !== 'RETIRED')` in the `Bind to Bus` selector in `DevicesPage.tsx`.

---

### BUG-012 — Stale Active Tab on Role Switch & Visually Flat Overview Trend Bars
- **Severity:** Minor
- **Priority:** P3
- **Module:** Control Room Shell (`App.tsx`) & Overview Chart (`OverviewPage.tsx`)
- **Environment:** Chrome (`qa-phase2`), `http://localhost:5173`, Test Case `TC-024`
- **Steps to Reproduce:**
  1. On Overview, inspect `Stored Telemetry Speed & Incident Trend (Last 60m)`.
  2. Log out from a sub-tab in the same browser session and sign in as another role.
- **Expected Result:**
  1. Trend chart bar heights clearly visualize bucket speed variations.
  2. Signing in starts cleanly on Overview/Live Tracking regardless of prior user's view state.
- **Actual Result:**
  1. Trend bars scale against peak `maxSpeedKmh` (`~82 km/h`) while fleet 5-min averages cluster around `32–36 km/h`, rendering all 13 bars at nearly identical ~33px heights.
  2. Switching accounts in the same tab keeps the prior `activeNav` view active instead of resetting on login/logout.
- **Screenshot Reference:** [`overview.png`](file:///c:/Projects/TransitPulse/docs/qa/screenshots/overview.png)
- **Suggested Fix:** Scale the Overview trend bars relative to `max(avgSpeedKmh)` (or plot both min/avg/max) and reset `activeNav` to `'live'` when `user` logs out.

---

### BUG-013 — WCAG 2.0 AA Color Contrast Violations Across Login & Control-Room Views
- **Severity:** Minor
- **Priority:** P2
- **Module:** UI Design System & Accessibility (`LoginView.tsx`, `OverviewPage.tsx`, `FleetPage.tsx`, `DevicesPage.tsx`, `RoutesPage.tsx`, `TripsPage.tsx`, `AlertsPage.tsx`)
- **Environment:** Playwright + `@axe-core/playwright` (`chromium`, `firefox`, `webkit`, `mobile-chrome`, `tablet`), `tests/e2e/a11y.spec.ts`
- **Steps to Reproduce:**
  1. Run `AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()` on Login and authenticated pages.
- **Expected Result:** Foreground/background text contrast meets WCAG 2.0 AA (`>= 4.5:1` normal text).
- **Actual Result:** Axe-core reports `color-contrast` violations across all 5 browser engines:
  - Login: `.bg-sky-600` white button text (`#ffffff` on `#0284c7` = `4.09:1`), muted footer `text-slate-500` (`#64748b` on `#080d17` = `4.08:1`).
  - Overview (`23` nodes), Trip History (`18` nodes), Routes & Stops (`13` nodes), Alerts (`10` nodes), Fleet (`1` node), GPS Devices (`1` node) — predominantly muted `text-slate-500` / `bg-sky-600` elements.
- **Log / Evidence Reference:** Playwright `a11y.spec.ts` Axe scan output (`results.json`).
- **Suggested Fix:** Darken primary `sky-600` button backgrounds (`bg-sky-700` or `#0369a1` for `>= 4.5:1` with white text) and lighten muted `text-slate-500` labels to `text-slate-400` (`#94a3b8`, `> 6:1` on `#080d17`).

---

### BUG-014 — Missing `<select>` / Range Accessible Names (`select-name`, `label`) & Scrollable Keyboard Focus
- **Severity:** Minor
- **Priority:** P2
- **Module:** Accessibility (`FleetPage.tsx`, `DevicesPage.tsx`, `RoutesPage.tsx`, `TripsPage.tsx`, `AlertsPage.tsx`, `AuditLogsPage.tsx`)
- **Environment:** Playwright + `@axe-core/playwright`, `tests/e2e/a11y.spec.ts`
- **Steps to Reproduce:**
  1. Run `@axe-core/playwright` (`wcag2a`, `wcag2aa`) across authenticated Fleet, Devices, Routes, Trips, Alerts, and Audit Logs pages.
- **Expected Result:** Every `<select>`, `<input>`, and scrollable data table container passes Axe `select-name`, `label`, and `scrollable-region-focusable`.
- **Actual Result:** Axe-core flagged `select-name` on Fleet (`2` selects), GPS Devices (`1` select), Alerts (`4` filter selects), and Audit Logs (`1` select); `label` on Routes (`2` inputs) and Trips (`1` range slider); and `scrollable-region-focusable` (`1` region) on Audit Logs.
- **Log / Evidence Reference:** Playwright `a11y.spec.ts` (`WCAG violations found` across all 5 browsers).
- **Suggested Fix:** Add `aria-label` or `<label htmlFor>` on every `<select>`, `<input>`, and timeline `<input type="range">`, and add `tabIndex={0}` + `aria-label` on scrollable table wrappers in `AuditLogsPage.tsx`.

