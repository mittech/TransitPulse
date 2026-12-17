import { test, expect, API_URL, getStoredSession } from './fixtures/auth.fixture.js';
import { BaseShellPage } from './pages/BaseShellPage.js';
import { LiveTrackingPage } from './pages/LiveTrackingPage.js';

test.describe('Security Hardening & Bundle Navigation E2E @smoke @regression', () => {
  test('renders Leaflet markers via safe DOM nodes with zero XSS vectors across lazy routes', async ({
    adminPage,
    playwright,
  }) => {
    const errors: string[] = [];
    adminPage.on('pageerror', (err) => errors.push(err.message));

    // Verify API blocks stored XSS payloads across write routes
    const admin = getStoredSession('admin');
    const api = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });

    try {
      const badBusRes = await api.post('/api/v1/buses', {
        data: {
          fleetNumber: '<img src=x onerror=alert(1)>',
          registrationPlate: 'GJ01XSS1',
          model: 'Test Bus',
          capacity: 40,
        },
      });
      expect(badBusRes.status()).toBe(400);

      const badDevRes = await api.post('/api/v1/devices', {
        data: {
          deviceUid: '<script>window.__xss=1</script>',
          firmwareVersion: '1.0.0',
        },
      });
      expect(badDevRes.status()).toBe(400);
    } finally {
      await api.dispose();
    }

    // Walk every lazy-loaded page and confirm zero console/page errors and zero unsafe Leaflet attributes
    const live = new LiveTrackingPage(adminPage);
    await live.open();
    await expect(adminPage.locator('.leaflet-container')).toBeVisible();
    await expect(
      adminPage.locator('.leaflet-marker-pane .leaflet-marker-icon').first(),
    ).toBeVisible({
      timeout: 12_000,
    });

    const unsafeDomCount = await adminPage.evaluate(() => {
      const pane = document.querySelector('.leaflet-pane');
      if (!pane) return -1;
      return pane.querySelectorAll('script, [onerror], [onload], [onclick]').length;
    });
    expect(unsafeDomCount).toBe(0);

    const shell = new BaseShellPage(adminPage);
    for (const label of [
      'Overview',
      'Fleet',
      'GPS Devices',
      'Routes & Stops',
      'Trip History',
      'Alerts',
      'Audit Logs',
    ] as const) {
      await shell.goTo(label);
      await expect(adminPage.locator('main')).not.toBeEmpty();
    }

    expect(errors).toEqual([]);
  });
});
