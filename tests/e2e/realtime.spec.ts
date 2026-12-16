import { test, expect, API_URL, getStoredSession } from './fixtures/auth.fixture.js';
import { LiveTrackingPage } from './pages/LiveTrackingPage.js';

test.describe('Real-Time Socket.IO Telemetry & Alert Push @realtime @smoke', () => {
  test('reflects newly ingested bus telemetry and overspeed alert in UI without refresh', async ({
    viewerPage,
    playwright,
  }) => {
    const admin = getStoredSession('admin');
    const api = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });

    const suffix = `${Date.now().toString().slice(-6)}`;
    const fleetNumber = `E2E-RT-${suffix}`;
    const routes = (
      (await (await api.get('/api/v1/routes')).json()) as {
        data: Array<{
          id: string;
          code: string;
          stops: Array<{ latitude: number; longitude: number }>;
        }>;
      }
    ).data;
    const tp101 = routes.find((r) => r.code === 'TP-101')!;
    const stop = tp101.stops[0];

    const busId = (
      (await (
        await api.post('/api/v1/buses', {
          data: {
            fleetNumber,
            registrationPlate: `E2ER${suffix}`,
            model: 'Realtime E2E Bus',
            capacity: 45,
            assignedRouteId: tp101.id,
          },
        })
      ).json()) as { data: { id: string } }
    ).data.id;

    const devData = (
      (await (
        await api.post('/api/v1/devices', {
          data: { deviceUid: `E2E-RTDEV-${suffix}`, busId },
        })
      ).json()) as { data: { id: string; deviceUid: string; apiKey: string } }
    ).data;

    try {
      const live = new LiveTrackingPage(viewerPage);
      await live.open();
      await expect(viewerPage.getByText('WS: CONNECTED')).toBeVisible();

      // Filter search box to this newly created fleet number so it's visible cleanly
      await live.searchInput.fill(fleetNumber);

      // Push an overspeed telemetry ping directly through the ingest API
      const ingestCtx = await playwright.request.newContext({ baseURL: API_URL });
      const res = await ingestCtx.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: {
          recordedAt: new Date(Date.now() - 1000).toISOString(),
          seq: 1,
          latitude: stop.latitude,
          longitude: stop.longitude,
          speedKmh: 92,
          heading: 120,
        },
      });
      expect(res.status()).toBe(200);
      await ingestCtx.dispose();

      // Assert live UI reflects telemetry & alert via Socket.IO without reloading page
      const marker = viewerPage.locator('.leaflet-marker-pane .leaflet-marker-icon', {
        hasText: fleetNumber.replace('BUS-', ''),
      });
      await expect(marker).toBeVisible({ timeout: 10_000 });
      await expect(viewerPage.locator('header button', { hasText: /ALERTS$/ })).toContainText(
        /[1-9]\d*\s+ALERTS/,
      );

      // Right-hand Fleet Strip is visible on >= 1280px viewports
      if ((viewerPage.viewportSize()?.width ?? 0) >= 1280) {
        await expect(live.fleetStripButton(fleetNumber)).toContainText('92 km/h');
        await expect(viewerPage.locator('div.w-80', { hasText: 'Active Incidents' })).toContainText(
          fleetNumber,
        );
      }
    } finally {
      await api.patch(`/api/v1/devices/${devData.id}`, {
        data: { status: 'REVOKED', busId: null },
      });
      await api.delete(`/api/v1/buses/${busId}`);
      await api.dispose();
    }
  });
});
