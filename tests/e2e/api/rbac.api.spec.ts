import { test, expect, API_URL, getStoredSession } from '../fixtures/auth.fixture.js';

test.describe('API RBAC Enforcement @rbac @negative', () => {
  test('enforces VIEWER read-only and OPERATOR write boundaries across every module @smoke', async ({
    playwright,
  }) => {
    const admin = getStoredSession('admin');
    const operator = getStoredSession('operator');
    const viewer = getStoredSession('viewer');

    const adminCtx = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });
    const opCtx = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${operator.accessToken}` },
    });
    const viewerCtx = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${viewer.accessToken}` },
    });

    const routes = (
      (await (await adminCtx.get('/api/v1/routes')).json()) as { data: Array<{ id: string }> }
    ).data;
    const sampleRouteId = routes[0].id;
    const buses = (
      (await (await adminCtx.get('/api/v1/buses?limit=1')).json()) as {
        data: Array<{ id: string }>;
      }
    ).data;
    const sampleBusId = buses[0].id;
    const devices = (
      (await (await adminCtx.get('/api/v1/devices')).json()) as { data: Array<{ id: string }> }
    ).data;
    const sampleDeviceId = devices[0].id;

    // Audit Logs: ADMIN only
    expect((await viewerCtx.get('/api/v1/audit-logs')).status()).toBe(403);
    expect((await opCtx.get('/api/v1/audit-logs')).status()).toBe(403);
    expect((await adminCtx.get('/api/v1/audit-logs')).status()).toBe(200);

    // Users list: ADMIN only
    expect((await viewerCtx.get('/api/v1/users')).status()).toBe(403);
    expect((await opCtx.get('/api/v1/users')).status()).toBe(403);

    // Fleet writes: VIEWER blocked on POST/PATCH/DELETE; OPERATOR blocked on DELETE
    expect(
      (
        await viewerCtx.post('/api/v1/buses', {
          data: { fleetNumber: 'E2E-NO', registrationPlate: 'E2ENO1', model: 'X', capacity: 40 },
        })
      ).status(),
    ).toBe(403);
    expect(
      (await viewerCtx.patch(`/api/v1/buses/${sampleBusId}`, { data: { capacity: 50 } })).status(),
    ).toBe(403);
    expect((await viewerCtx.delete(`/api/v1/buses/${sampleBusId}`)).status()).toBe(403);
    expect((await opCtx.delete(`/api/v1/buses/${sampleBusId}`)).status()).toBe(403);

    // Devices writes: VIEWER and OPERATOR blocked on POST/PATCH/rotate-key
    expect(
      (await viewerCtx.post('/api/v1/devices', { data: { deviceUid: 'E2E-DEV-NO' } })).status(),
    ).toBe(403);
    expect(
      (await opCtx.post('/api/v1/devices', { data: { deviceUid: 'E2E-DEV-NO' } })).status(),
    ).toBe(403);
    expect((await opCtx.post(`/api/v1/devices/${sampleDeviceId}/rotate-key`)).status()).toBe(403);

    // Routes writes: VIEWER blocked on POST/PATCH; OPERATOR blocked on POST
    expect(
      (
        await viewerCtx.patch(`/api/v1/routes/${sampleRouteId}`, { data: { maxSpeedKmh: 60 } })
      ).status(),
    ).toBe(403);
    expect(
      (
        await opCtx.post('/api/v1/routes', {
          data: {
            code: 'NOPE',
            name: 'Nope Route',
            waypoints: [
              [23.0, 72.5],
              [23.01, 72.51],
            ],
            stops: [
              { sequenceOrder: 1, name: 'S1', latitude: 23.0, longitude: 72.5 },
              { sequenceOrder: 2, name: 'S2', latitude: 23.01, longitude: 72.51 },
            ],
          },
        })
      ).status(),
    ).toBe(403);

    // Trips writes: VIEWER blocked
    expect(
      (
        await viewerCtx.post('/api/v1/trips', {
          data: { busId: sampleBusId, routeId: sampleRouteId },
        })
      ).status(),
    ).toBe(403);

    await Promise.all([adminCtx.dispose(), opCtx.dispose(), viewerCtx.dispose()]);
  });
});
