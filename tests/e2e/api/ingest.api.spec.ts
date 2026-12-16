import { test, expect, API_URL, getStoredSession } from '../fixtures/auth.fixture.js';

test.describe('API Telemetry Ingestion, Dedup & Validation @regression', () => {
  test('validates device auth, dedup, out-of-order, time bounds, coords & payload size', async ({
    playwright,
  }) => {
    const admin = getStoredSession('admin');
    const api = await playwright.request.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
    });

    const uidSuffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const routesRes = await api.get('/api/v1/routes');
    const routesJson = (await routesRes.json()) as {
      data: Array<{
        id: string;
        code: string;
        stops: Array<{ latitude: number; longitude: number }>;
      }>;
    };
    const route = routesJson.data.find((r) => r.code === 'TP-101')!;
    const stop = route.stops[0];

    const busRes = await api.post('/api/v1/buses', {
      data: {
        fleetNumber: `E2E-ING-${uidSuffix}`,
        registrationPlate: `E2EING${uidSuffix.slice(-6)}`,
        model: 'E2E Test Bus',
        capacity: 40,
        assignedRouteId: route.id,
      },
    });
    expect(busRes.status()).toBe(201);
    const busId = ((await busRes.json()) as { data: { id: string } }).data.id;

    const devRes = await api.post('/api/v1/devices', {
      data: { deviceUid: `E2E-DEV-${uidSuffix}`, busId },
    });
    expect(devRes.status()).toBe(201);
    const devData = (
      (await devRes.json()) as { data: { id: string; deviceUid: string; apiKey: string } }
    ).data;

    try {
      const devClient = await playwright.request.newContext({ baseURL: API_URL });
      const baseTime = Date.now() - 20_000;
      const validPayload = {
        recordedAt: new Date(baseTime).toISOString(),
        seq: 1,
        latitude: stop.latitude,
        longitude: stop.longitude,
        speedKmh: 36,
        heading: 90,
      };

      // Missing credentials -> 401
      const noHeaders = await devClient.post('/api/v1/telemetry/ingest', { data: validPayload });
      expect(noHeaders.status()).toBe(401);

      // Wrong key -> 401
      const badKey = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': 'wrong_key' },
        data: validPayload,
      });
      expect(badKey.status()).toBe(401);

      // Valid ping -> 200 processed (@smoke check)
      const ok = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: validPayload,
      });
      expect(ok.status()).toBe(200);
      expect(((await ok.json()) as { data: { status: string } }).data.status).toBe('processed');

      // Duplicate seq -> 200 duplicate_ignored
      const dup = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: validPayload,
      });
      expect(dup.status()).toBe(200);
      expect(((await dup.json()) as { data: { status: string } }).data.status).toBe(
        'duplicate_ignored',
      );

      // Out-of-order timestamp -> 202 out_of_order_archived
      const ooo = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: { ...validPayload, seq: 2, recordedAt: new Date(baseTime - 5000).toISOString() },
      });
      expect(ooo.status()).toBe(202);
      expect(((await ooo.json()) as { data: { status: string } }).data.status).toBe(
        'out_of_order_archived',
      );

      // Future timestamp > 30s -> 400
      const future = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: { ...validPayload, seq: 3, recordedAt: new Date(Date.now() + 60_000).toISOString() },
      });
      expect(future.status()).toBe(400);

      // Older than 30 days -> 400
      const stale = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: {
          ...validPayload,
          seq: 4,
          recordedAt: new Date(Date.now() - 32 * 86_400_000).toISOString(),
        },
      });
      expect(stale.status()).toBe(400);

      // Out-of-range latitude & speed (catches BUG-002 when API runs under tsx watch)
      const badLat = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: { ...validPayload, seq: 5, latitude: 91 },
      });
      expect(badLat.status(), 'BUG-002: expected 400 VALIDATION_ERROR for latitude 91').toBe(400);

      const badSpd = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: { ...validPayload, seq: 6, speedKmh: 181 },
      });
      expect(badSpd.status(), 'BUG-002: expected 400 VALIDATION_ERROR for speedKmh 181').toBe(400);

      // Payload > 100kb (catches BUG-008)
      const bigBody = await devClient.post('/api/v1/telemetry/ingest', {
        headers: { 'X-Device-Id': devData.deviceUid, 'X-Device-Key': devData.apiKey },
        data: { ...validPayload, seq: 7, pad: 'x'.repeat(105_000) },
      });
      expect(bigBody.status(), 'BUG-008: expected 413 Payload Too Large').toBe(413);

      await devClient.dispose();
    } finally {
      await api.patch(`/api/v1/devices/${devData.id}`, {
        data: { status: 'REVOKED', busId: null },
      });
      await api.delete(`/api/v1/buses/${busId}`);
      await api.dispose();
    }
  });
});
