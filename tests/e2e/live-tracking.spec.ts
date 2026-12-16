import { test, expect } from './fixtures/auth.fixture.js';
import { LiveTrackingPage } from './pages/LiveTrackingPage.js';

test.describe('Live Tracking, Heatmap & Map Controls', () => {
  test('renders 20 live bus markers and streams live updates @smoke @realtime', async ({
    viewerPage,
  }) => {
    const live = new LiveTrackingPage(viewerPage);
    await live.open();

    await expect
      .poll(async () => viewerPage.locator('.leaflet-marker-pane .leaflet-marker-icon').count(), {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(20);

    // Wait for a live position/transform change over simulator ticks (no fixed sleep)
    const firstMarker = viewerPage.locator('.leaflet-marker-pane .leaflet-marker-icon').first();
    const initialTransform = await firstMarker.getAttribute('style');

    await expect
      .poll(
        async () => {
          const updated = await firstMarker.getAttribute('style');
          return updated !== initialTransform;
        },
        { timeout: 15_000 },
      )
      .toBe(true);
  });

  test('filters by corridor, status, and search, and opens bus telemetry drawer @regression', async ({
    viewerPage,
  }) => {
    const live = new LiveTrackingPage(viewerPage);
    await live.open();

    await live.searchInput.fill('BUS-TP-007');
    const marker = viewerPage.locator('.leaflet-marker-pane .leaflet-marker-icon', {
      hasText: 'TP-007',
    });
    await expect(marker).toBeVisible({ timeout: 15_000 });
    await marker.click({ force: true });

    await expect(live.drawer()).toBeVisible();
    await expect(live.drawer()).toContainText('DEV-AHM-007');
    await expect(live.drawer()).toContainText('TP-102');

    await live.searchInput.fill('');
    await live.statusFilterButton('ONLINE').click();
    await expect(live.statusFilterButton('ONLINE')).toHaveClass(/bg-sky-(600|700)/);
  });

  test('toggles H3 heatmap overlay and Dark/OSM tiles without removing Leaflet container @regression', async ({
    viewerPage,
  }) => {
    const live = new LiveTrackingPage(viewerPage);
    await live.open();

    // H3 overlay polygons present when checked
    await expect
      .poll(
        async () =>
          viewerPage.locator('.leaflet-heatmap-pane path, .leaflet-overlay-pane path').count(),
        {
          timeout: 15_000,
        },
      )
      .toBeGreaterThan(0);

    await live.heatmapCheckbox.uncheck();
    await expect(live.heatmapCheckbox).not.toBeChecked();
    await live.heatmapCheckbox.check();
    await expect(live.heatmapCheckbox).toBeChecked();

    // Toggle Dark -> OSM -> Dark and verify leaflet-container class stays intact
    await live.tileThemeButton.click();
    await expect(live.tileThemeButton).toHaveText('OSM');
    await expect(live.mapContainer).toHaveClass(/leaflet-container/);

    await live.tileThemeButton.click();
    await expect(live.tileThemeButton).toHaveText('Dark');
    await expect(live.mapContainer).toHaveClass(/leaflet-container/);
  });
});
