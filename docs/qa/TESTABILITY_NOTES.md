# TransitPulse — Testability & Selector Notes

While authoring Playwright Page Objects (`tests/e2e/pages/`) without modifying application source code, the following testability gaps and missing `data-testid` / accessibility hooks were identified:

> **Post-Fix Status (`BUG-007` & `BUG-014` Resolved):** Accessible `htmlFor`/`id`/`name` associations and filter `<select>` / slider `aria-label` attributes listed below have been implemented and pass `@axe-core/playwright` (`0` violations across all 5 browsers). Only optional semantic `data-testid` enhancements remain below as future test ergonomics improvements.

| Page / Component | Hook / Attribute Status | Current POM Locator | Remaining Optional Addition |
| :--- | :--- | :--- | :--- |
| [LoginView.tsx](../../apps/web/src/components/LoginView.tsx#L70-L95) | `htmlFor`/`id`/`name` **fixed (`BUG-007`)**; optional `data-testid` not added | `input[type="email"]`, `input[type="password"]` | Optional `data-testid="login-submit"` and `data-testid="login-error"` |
| [LiveMapCanvas.tsx](../../apps/web/src/components/LiveMapCanvas.tsx#L50-L60) | Dynamic Leaflet `divIcon` bus markers have no `data-testid` or `aria-label` | `.leaflet-marker-pane .leaflet-marker-icon` + text filter | Optional `data-testid="bus-marker-${bus.fleetNumber}"` and `aria-label` inside marker HTML |
| [LiveTrackingPage.tsx](../../apps/web/src/pages/LiveTrackingPage.tsx#L198-L205) | Dark/OSM button text flips dynamically (`Dark` ↔ `OSM`) without `data-testid` | `locator('button', { hasText: /^(Dark|OSM)$/ })` | Optional `data-testid="map-theme-toggle"` and `aria-label="Toggle map dark theme"` |
| [BusTelemetryDrawer.tsx](../../apps/web/src/components/BusTelemetryDrawer.tsx#L52) | Drawer container has no `role="complementary"` or `data-testid` | `div.w-80` containing `View Trip History` button | Optional `role="region"` + `aria-label="Bus Telemetry Details"` + `data-testid="bus-telemetry-drawer"` |
| [OverviewPage.tsx](../../apps/web/src/pages/OverviewPage.tsx#L65-L133) | KPI cards and trend bars lack semantic `data-testid`s | `div.rounded-xl` matching card title text | Optional `data-testid="kpi-total-fleet"`, `kpi-online-buses`, `kpi-offline-buses`, `kpi-active-incidents` |
| [FleetPage.tsx](../../apps/web/src/pages/FleetPage.tsx#L513-L595) | Modal `htmlFor`/`id` & select `aria-label` **fixed (`BUG-007`/`014`)** | `form` input locators | Optional `data-testid` attributes on modal fields |
| [DevicesPage.tsx](../../apps/web/src/pages/DevicesPage.tsx#L400-L520) | `htmlFor`/`id` & select `aria-label` **fixed (`BUG-007`/`014`)**; key modal lacks `data-testid` | `div.fixed` matching `'One-Time Device Credential'` | Optional `data-testid="device-raw-key"` |
| [AlertsPage.tsx](../../apps/web/src/pages/AlertsPage.tsx#L135-L189) | Filter `<select>` `aria-label` **fixed (`BUG-014`)** | `select` matched via `<option value="...">` / `getByLabel` | None required (`BUG-014` resolved) |
| [AuditLogsPage.tsx](../../apps/web/src/pages/AuditLogsPage.tsx#L73-L88) | Select `aria-label` & table `tabIndex={0}` **fixed (`BUG-014`)** | `select` matched via `<option value="gps_device">` / `getByLabel` | None required (`BUG-014` resolved) |
| [App.tsx](../../apps/web/src/App.tsx#L150-L183) | Header role badge & WS status pill rely on text matching | `header span` text regex | Optional `data-testid="header-role-badge"`, `"ws-status-pill"`, `"online-fleet-counter"` |
