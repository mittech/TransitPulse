import { test, expect, API_URL, getStoredSession } from './fixtures/auth.fixture.js';
import { createCompletedTripFixture } from './fixtures/trip.fixture.js';
import { TripsPage } from './pages/TripsPage.js';

test.describe('Trip History & Breadcrumb Replay', () => {
  test('displays trip metrics and operates replay play, pause, speed, reset, and seek controls @smoke @regression', async ({
    viewerPage,
    playwright,
  }, testInfo) => {
    const uniqueTag = `${Date.now().toString().slice(-6)}${testInfo.parallelIndex}${Math.floor(Math.random() * 90 + 10)}`;
    const fixture = await createCompletedTripFixture(playwright, uniqueTag, 25);

    try {
      // Verify backend trip telemetry before UI assertions
      const viewerSession = getStoredSession('viewer');
      const verifyCtx = await playwright.request.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { Authorization: `Bearer ${viewerSession.accessToken}` },
      });
      try {
        const res = await verifyCtx.get(`/api/v1/trips/${fixture.tripId}/telemetry`);
        expect(res.status()).toBe(200);
        const body = (await res.json()) as {
          data: {
            trip: {
              status: string;
              pointCount: number;
              distanceMeters: number;
              maxSpeedKmh: number;
            };
            totalPoints: number;
            points: Array<{ isOutOfOrder: boolean; speedKmh: number; recordedAt: string }>;
          };
        };
        expect(body.data.trip.status).toBe('COMPLETED');
        expect(body.data.trip.pointCount).toBe(25);
        expect(body.data.totalPoints).toBe(25);
        expect(body.data.points).toHaveLength(25);
        expect(body.data.trip.distanceMeters).toBeGreaterThan(800);
        expect(body.data.points.every((p) => !p.isOutOfOrder)).toBe(true);
      } finally {
        await verifyCtx.dispose();
      }

      const trips = new TripsPage(viewerPage);
      await trips.open();

      // Select our exact deterministic fixture trip card by unique trip ID
      const fixtureCard = trips.tripCardById(fixture.tripId);
      await expect(fixtureCard).toBeVisible();
      await expect(fixtureCard).toContainText(fixture.fleetNumber);
      await expect(fixtureCard).toContainText('COMPLETED');
      await expect(fixtureCard).toContainText('25 pts');
      await fixtureCard.click();

      // Verify summary metrics bar, map polylines (Planned + Actual), and enabled controls
      await expect(trips.summaryMetrics).toContainText(fixture.fleetNumber);
      await expect(trips.summaryMetrics).toContainText(`(${fixture.routeCode})`);
      await expect(trips.summaryMetrics).toContainText(
        `Max ${fixture.maxSpeedKmh.toFixed(1)} km/h`,
      );
      await expect
        .poll(() => viewerPage.locator('.leaflet-overlay-pane path').count(), { timeout: 10_000 })
        .toBeGreaterThanOrEqual(2);

      await expect(trips.playOrPauseButton).toBeEnabled({ timeout: 10_000 });
      await expect(trips.slider).toBeVisible();
      await expect(trips.slider).toHaveAttribute('max', '24');
      await expect(trips.slider).toHaveValue('24');

      // Verify explicit seek interactions update slider position and telemetry readout
      await trips.slider.fill('6');
      await expect(trips.slider).toHaveValue('6');
      const readoutAt6 = await trips.telemetryReadout.innerText();
      expect(readoutAt6).toMatch(/km\/h/);

      await trips.slider.fill('18');
      await expect(trips.slider).toHaveValue('18');
      const readoutAt18 = await trips.telemetryReadout.innerText();
      expect(readoutAt18).not.toBe(readoutAt6);

      // Test speed selection (switch to 4x, verify active, switch to 1x for deterministic play/pause)
      await trips.speedButton(4).click();
      await expect(trips.speedButton(4)).toHaveClass(/bg-sky-(600|700)/);
      await trips.speedButton(1).click();
      await expect(trips.speedButton(1)).toHaveClass(/bg-sky-(600|700)/);

      // Reset moves cursor cleanly back to 0
      await trips.resetButton.click();
      await expect(trips.slider).toHaveValue('0');

      // Play advances cursor smoothly -> Pause stops cleanly -> Reset returns to 0
      await trips.playOrPauseButton.click();
      await expect(viewerPage.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      await expect
        .poll(async () => Number(await trips.slider.inputValue()), { timeout: 10_000 })
        .toBeGreaterThan(0);

      await viewerPage.getByRole('button', { name: 'Pause', exact: true }).click();
      await expect(viewerPage.getByRole('button', { name: 'Replay', exact: true })).toBeVisible();

      await trips.resetButton.click();
      await expect(trips.slider).toHaveValue('0');
    } finally {
      await fixture.cleanup();
    }
  });
});
