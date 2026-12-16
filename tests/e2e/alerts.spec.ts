import { test, expect, API_URL, getStoredSession } from './fixtures/auth.fixture.js';
import { AlertsPage } from './pages/AlertsPage.js';

test.describe('Alerts Triage, Grouping & Lifecycle @realtime', () => {
  test('triggers real-time overspeed alert, acknowledges, and resolves cleanly @smoke', async ({
    operatorPage,
    playwright,
  }) => {
    const admin = getStoredSession('admin');
    const api = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });

    const suffix = `${Date.now().toString().slice(-6)}`;
    const fleetNumber = `E2E-ALT-${suffix}`;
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
            registrationPlate: `E2EA${suffix}`,
            model: 'Alert E2E Bus',
            capacity: 40,
            assignedRouteId: tp101.id,
          },
        })
      ).json()) as { data: { id: string } }
    ).data.id;

    const devData = (
      (await (
        await api.post('/api/v1/devices', {
          data: { deviceUid: `E2E-ADEV-${suffix}`, busId },
        })
      ).json()) as { data: { id: string; deviceUid: string; apiKey: string } }
    ).data;

    try {
      const alertsPage = new AlertsPage(operatorPage);
      await alertsPage.open();

      // Trigger overspeed ping via device ingest API
      const ingestCtx = await playwright.request.newContext({ baseURL: API_URL });
      const res = await ingestCtx.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: {
          recordedAt: new Date(Date.now() - 2000).toISOString(),
          seq: 1,
          latitude: stop.latitude,
          longitude: stop.longitude,
          speedKmh: 89,
          heading: 90,
        },
      });
      expect(res.status()).toBe(200);
      await ingestCtx.dispose();

      // Filter by OPEN & OVERSPEED so newly triggered alert is always on Page 1
      await alertsPage.typeSelect.selectOption('OVERSPEED');
      await alertsPage.statusSelect.selectOption('OPEN');
      await operatorPage.getByRole('button', { name: 'Refresh alerts' }).click();
      const row = alertsPage.row(fleetNumber);
      await expect(row).toBeVisible();
      await expect(row).toContainText('OVERSPEED');
      await expect(row).toContainText('OPEN');

      await row.getByRole('button', { name: /ack/i }).click();
      await expect(row).toBeHidden();
      await alertsPage.statusSelect.selectOption('ACKNOWLEDGED');
      await expect(row).toBeVisible();
      await expect(row).toContainText('ACKNOWLEDGED');

      await row.getByRole('button', { name: /resolve/i }).click();
      const modal = operatorPage.locator('form', { hasText: `Resolve Incident (${fleetNumber}` });
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: 'Confirm Resolution' }).click();
      await expect(row).toBeHidden();
      await alertsPage.statusSelect.selectOption('RESOLVED');
      await expect(row).toBeVisible();
      await expect(row).toContainText('RESOLVED');
    } finally {
      await api.patch(`/api/v1/devices/${devData.id}`, {
        data: { status: 'REVOKED', busId: null },
      });
      await api.delete(`/api/v1/buses/${busId}`);
      await api.dispose();
    }
  });
});
