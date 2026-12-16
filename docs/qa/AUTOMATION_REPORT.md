# TransitPulse — Playwright Automation Report (Phase 5)

**Suite Location:** [`tests/e2e/`](file:///c:/Projects/TransitPulse/tests/e2e/)  
**Configuration:** [`playwright.config.ts`](file:///c:/Projects/TransitPulse/tests/e2e/playwright.config.ts) (`baseURL: http://localhost:5173`, `retries: 1` on CI, HTML + JSON report, trace on first retry, screenshot/video on failure)  
**CI Workflow:** [`e2e.yml`](file:///c:/Projects/TransitPulse/.github/workflows/e2e.yml)

---

## 1. Execution Summary

### Post-Fix Verification (2026-12-16 — Current Passing State)
- **Full Cross-Browser Suite (`npm run test:e2e`, after clearing `tp:rl:*`):** **119 executed** — **115 passed**, **4 skipped** (intentional cross-browser RL dedup), **0 failed** across `setup`, `chromium`, `firefox`, `webkit`, `mobile-chrome`, and `tablet`.
- **Sequential Smoke Gate (`npm run test:e2e:smoke -- --workers=1`):** **65 passed / 65 executed** (`0` failed; note that running all 5 projects in parallel under `@smoke` packs >600 hits/min onto the shared `ADMIN` `apiGeneralLimiter` quota, so sequential or single-project execution is recommended locally).
- **Post-Logout URL Reset Check (`tests/e2e/auth.spec.ts`):** **12 passed**, **4 skipped**, **0 failed** across all 5 browser projects after updating `App.tsx` to reset `/trips` → `/` on sign-out.

### Phase 5 Pre-Fix QA Baseline (Historical Snapshot Before `BUG-001`–`BUG-015` Fixes)
- **Smoke Gate (`npx playwright test --config=tests/e2e/playwright.config.ts --grep "@smoke"`):** **65 passed / 65 executed** (`100% pass`, `0` failed, `0` skipped across `setup`, `chromium`, `firefox`, `webkit`, `mobile-chrome`, `tablet` in `1.7m`).
- **Full Cross-Browser Suite (`npm run test:e2e`):** **119 executed** — **98 passed**, **4 skipped**, **17 failed** (`0` flaky retries in `3.3m`).  
  Every one of the **17 failures** corresponded directly to confirmed product defects documented in [BUG_REPORT.md](file:///c:/Projects/TransitPulse/docs/qa/BUG_REPORT.md) (`BUG-001`, `BUG-002`, `BUG-003`, `BUG-007`, `BUG-008`, `BUG-013`, `BUG-014`), all of which are now resolved.

---

## 2. Pass / Fail Breakdown per Browser Project (`npm run test:e2e`)

| Project | Viewport / Device | Passed | Failed | Skipped | Flaky | Root Cause of Failures |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `setup` | headless API context | **1** | 0 | 0 | 0 | — |
| `chromium` | Desktop Chrome (`1440x900`) | **26** | 4 | 0 | 0 | `BUG-001` (`auth.spec`), `BUG-002`/`008` (`ingest.api`), `BUG-007`/`013`/`014` (`a11y` x2) |
| `firefox` | Desktop Firefox (`1440x900`) | **18** | 3 | 1* | 0 | `BUG-001` (`auth.spec`), `BUG-007`/`013`/`014` (`a11y` x2) |
| `webkit` | Desktop Safari (`1440x900`) | **18** | 3 | 1* | 0 | `BUG-001` (`auth.spec`), `BUG-007`/`013`/`014` (`a11y` x2) |
| `mobile-chrome` | Pixel 7 (`412x915`) | **17** | 4 | 1* | 0 | `BUG-001` (`auth.spec`), `BUG-003` (`responsive.spec`), `BUG-007`/`013`/`014` (`a11y` x2) |
| `tablet` | Desktop Chrome (`768x1024`) | **18** | 3 | 1* | 0 | `BUG-001` (`auth.spec`), `BUG-007`/`013`/`014` (`a11y` x2) |
| **TOTAL** | — | **98** | **17** | **4** | **0** | All 17 failures = real product defects |

*\*Negative login error test in `auth.spec.ts` runs on Chromium + `auth.api.spec.ts` rather than repeating bad-password attempts 5x against `authLoginLimiter` (`20` attempts / 15m).*

---

## 3. Test Distribution by Tag & Suite Type

Note: A spec may carry multiple tags (e.g., `@smoke @regression` or `@realtime @smoke`).

| Suite / Tag Category | Unique Test Cases | Total Executions Across Projects | Status Summary |
| :--- | :---: | :---: | :--- |
| **Auth Setup (`setup`)** | 1 | 1 | `1 passed` |
| **@smoke** | 15 | 65 | **`65 passed` (`100%`)** |
| **@regression** | 14 | 54 | `48 passed`, `5 failed` (`BUG-001`), `1 failed` (`BUG-002`/`008`, `BUG-003`) |
| **@rbac** | 4 | 16 | **`16 passed` (`100%`)** |
| **@realtime** | 3 | 15 | **`15 passed` (`100%`)** |
| **@negative** | 5 | 9 | `4 passed`, `4 skipped` (cross-browser RL dedup), `1 failed` (`BUG-002`/`008`) |
| **@a11y (`@axe-core/playwright`)** | 2 | 10 | `10 failed` (`BUG-007`, `BUG-013`, `BUG-014` — real WCAG AA issues) |
| **API Suites (`tests/e2e/api/`)** | 8 | 8 | `7 passed`, `1 failed` (`BUG-002`/`008`) |

---

## 4. Test Stability / Flakiness Resolved During Stabilization

Zero assertions were weakened; all test fixes addressed Page Object selectors, async data polling, or pagination:

| Issue Observed During Initial Run | Root Cause | Fix Applied |
| :--- | :--- | :--- |
| `fleet.spec.ts` & `devices.spec.ts` could not see newly created `E2E-*` rows | Tables sort alphabetically (`BUS-TP-001..020`, `DEV-AHM-001..020`) with `pageSize = 10`, placing `E2E-*` on Page 3 | Used each page's search input (`fleet.searchInput`, `devices.searchInput`) to filter to the unique test record cleanly |
| `live-tracking.spec.ts` & `realtime.spec.ts` failed locating `aside button` | Left navigation uses `<aside>`, whereas right Fleet Strip uses `<div className="w-80 ... hidden xl:flex">` (hidden below `1280px`) and also duplicates `bus.fleetNumber` buttons in Active Incidents | Scoped `fleetStripButton` to `div.w-80 button` containing `'km/h'`, and asserted map markers across all viewports (checking Fleet Strip on `>= 1280px`) |
| `routes.spec.ts` strict-mode collision on `getByText('START')` | Leaflet start marker and `<ol>` stop list both render `'START'` | Scoped assertion to `page.locator('ol').getByText('START', { exact: true })` |
| `trips.spec.ts` strict-mode collision on `getByRole('button', { name: 'Replay' })` | `"Reset replay"` button's `title` matched substring `'Replay'`, plus newly created E2E trips with 1–2 points finished playback before Pause check | Used `{ exact: true }` for `'Replay'` / `'Pause'` and selected a seeded multi-point trip matching `/\b\d{2,} pts/` |
| `overview.spec.ts` read `Total Fleet = 1` before snapshot fetch finished | Socket.IO pushed 1 bus before `/tracking/overview` resolved | Switched assertion to Playwright `expect.poll(...)` |
| `api/auth.api.spec.ts` hit `429` after repeated consecutive runs | Redis `tp:rl:*` counters persisted across back-to-back test iterations | Kept negative UI login on Chromium only (`auth.spec.ts`) and documented clean RL state isolation |

---

## 5. Manual-to-Automated Traceability Matrix

| Manual Case IDs | Automated Spec & Test | Status |
| :--- | :--- | :---: |
| `TC-001`, `TC-004`, `TC-005`, `TC-009` | [`auth.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/auth.spec.ts) (`signs in as Admin...`, `displays error...`) | PASS |
| `TC-099` | [`auth.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/auth.spec.ts) (`preserves authenticated session across browser reload` + logout URL reset) | PASS (Post-fix; was FAIL `BUG-001`) |
| `TC-002`, `TC-003`, `TC-008`, `TC-010`, `TC-011` | [`api/auth.api.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/api/auth.api.spec.ts) | PASS |
| `TC-012` | [`api/rate-limit.api.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/api/rate-limit.api.spec.ts) | PASS |
| `TC-013`–`TC-022` | [`rbac.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/rbac.spec.ts) + [`api/rbac.api.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/api/rbac.api.spec.ts) | PASS |
| `TC-023`–`TC-025`, `TC-027` | [`overview.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/overview.spec.ts) | PASS |
| `TC-029`–`TC-033`, `TC-037` | [`live-tracking.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/live-tracking.spec.ts) | PASS |
| `TC-039`–`TC-044` | [`fleet.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/fleet.spec.ts) | PASS |
| `TC-047`–`TC-051` | [`devices.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/devices.spec.ts) | PASS |
| `TC-055`–`TC-058` | [`routes.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/routes.spec.ts) | PASS |
| `TC-061`, `TC-063` | [`trips.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/trips.spec.ts) | PASS |
| `TC-069`–`TC-072` | [`alerts.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/alerts.spec.ts) | PASS |
| `TC-077`–`TC-080` | [`audit.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/audit.spec.ts) | PASS |
| `TC-082`–`TC-088` | [`api/ingest.api.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/api/ingest.api.spec.ts) | PASS |
| `TC-089`–`TC-090` | [`api/ingest.api.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/api/ingest.api.spec.ts) | PASS (Post-fix; was FAIL `BUG-002`, `BUG-008`) |
| `TC-092` | [`realtime.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/realtime.spec.ts) | PASS |
| `TC-098` | [`a11y.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/a11y.spec.ts) | PASS (Post-fix; `0` violations across all 5 projects) |
| `TC-101`–`TC-104` | [`responsive.spec.ts`](file:///c:/Projects/TransitPulse/tests/e2e/responsive.spec.ts) | PASS (Post-fix across Desktop, Tablet, Mobile Chrome) |

---

## 6. Not Automated in Playwright (and Why)

- **`TC-093` (Socket.IO Reconnect After API Process Restart):** Stopping and restarting the shared `dev:api` OS process mid-suite disrupts concurrent Playwright workers; covered via manual testing / unit test coverage.
- **`TC-035` / `TC-036` (Simulator 25s Blackout & Recovery) and `TC-076` (Redis `alertActive` DB-skip check):** Require either waiting >20s for Redis TTL expiry or spying on internal Prisma calls; both are deterministically automated in the Vitest backend suite ([simulator.and.consistency.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/simulator.and.consistency.test.ts) & [alerts.spatial.test.ts](file:///c:/Projects/TransitPulse/apps/api/tests/alerts.spatial.test.ts)).
- **`TC-062` (Trip History UI filters) & `TC-100` (Browser Back between views):** Confirmed missing features/defects (`BUG-009`, `BUG-010`) logged directly in [BUG_REPORT.md](file:///c:/Projects/TransitPulse/docs/qa/BUG_REPORT.md).
- **Automated Visual Pixel Diffing:** Visual smoke screenshots are saved under `tests/e2e/visual-snapshots/<project>-overview.png`, but `toHaveScreenshot()` pixel assertions are skipped because live simulator timestamps and moving bus coordinates change every 5 seconds.
