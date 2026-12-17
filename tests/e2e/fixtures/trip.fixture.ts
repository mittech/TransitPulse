import type { PlaywrightWorkerArgs } from '@playwright/test';
import { API_URL, getStoredSession } from './auth.fixture.js';

export interface CompletedTripFixture {
  tripId: string;
  busId: string;
  deviceId: string;
  fleetNumber: string;
  routeCode: string;
  pointCount: number;
  maxSpeedKmh: number;
  expectedDistanceKmMin: number;
  cleanup: () => Promise<void>;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function interpolateCorridorPoints(
  coords: [number, number][],
  count: number,
  maxDistanceMeters: number,
): Array<{ lat: number; lng: number }> {
  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [lng1, lat1] = coords[i];
    const [lng2, lat2] = coords[i + 1];
    const d = haversineMeters(lat1, lng1, lat2, lng2);
    segLengths.push(d);
    total += d;
  }

  const targetTotal = Math.min(maxDistanceMeters, total * 0.85);
  const result: Array<{ lat: number; lng: number }> = [];

  for (let p = 0; p < count; p++) {
    const targetDist = (p / Math.max(1, count - 1)) * targetTotal;
    let remaining = targetDist;
    let segIdx = 0;
    while (segIdx < segLengths.length - 1 && remaining > segLengths[segIdx]) {
      remaining -= segLengths[segIdx];
      segIdx++;
    }
    const segLen = segLengths[segIdx] || 1;
    const frac = Math.min(1, Math.max(0, remaining / segLen));
    const [lng1, lat1] = coords[segIdx];
    const [lng2, lat2] = coords[segIdx + 1];
    result.push({
      lat: Number((lat1 + (lat2 - lat1) * frac).toFixed(6)),
      lng: Number((lng1 + (lng2 - lng1) * frac).toFixed(6)),
    });
  }
  return result;
}

/**
 * Provisions an isolated, completed synthetic trip with 25 valid chronological telemetry points
 * along TP-101, then revokes the device and retires the temporary bus immediately so dashboard
 * fleet/online/heatmap KPIs and live simulator state remain completely unaffected.
 */
export async function createCompletedTripFixture(
  playwright: PlaywrightWorkerArgs['playwright'],
  uniqueTag: string,
  pointCount = 25,
): Promise<CompletedTripFixture> {
  const admin = getStoredSession('admin');
  const api = await playwright.request.newContext({
    baseURL: API_URL,
    extraHTTPHeaders: { Authorization: `Bearer ${admin.accessToken}` },
  });
  const ingestCtx = await playwright.request.newContext({ baseURL: API_URL });

  let busId: string | null = null;
  let deviceId: string | null = null;
  let tripId: string | null = null;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      if (tripId) {
        await api.patch(`/api/v1/trips/${tripId}/complete`).catch(() => {});
      }
      if (deviceId) {
        await api
          .patch(`/api/v1/devices/${deviceId}`, { data: { status: 'REVOKED', busId: null } })
          .catch(() => {});
      }
      if (busId) {
        await api.delete(`/api/v1/buses/${busId}`).catch(() => {});
      }
    } finally {
      await ingestCtx.dispose().catch(() => {});
      await api.dispose().catch(() => {});
    }
  };

  try {
    const routesRes = await api.get('/api/v1/routes');
    if (!routesRes.ok()) {
      throw new Error(`Failed loading routes for trip fixture: ${routesRes.status()}`);
    }
    const routesBody = (await routesRes.json()) as {
      data: Array<{
        id: string;
        code: string;
        maxSpeedKmh: number;
        geometry: { coordinates: [number, number][] };
      }>;
    };
    const route = routesBody.data.find((r) => r.code === 'TP-101') ?? routesBody.data[0];
    if (!route) throw new Error('No seeded route available for trip fixture');

    const fleetNumber = `E2E-TRIP-${uniqueTag}`;
    const plate = `GJ01TR${uniqueTag.slice(-4)}`;

    const busRes = await api.post('/api/v1/buses', {
      data: {
        fleetNumber,
        registrationPlate: plate,
        model: 'Synthetic Replay Fixture',
        capacity: 42,
        assignedRouteId: route.id,
        operationalStatus: 'ACTIVE',
      },
    });
    if (!busRes.ok()) {
      throw new Error(`Failed creating fixture bus: ${busRes.status()} ${await busRes.text()}`);
    }
    busId = ((await busRes.json()) as { data: { id: string } }).data.id;

    const devRes = await api.post('/api/v1/devices', {
      data: {
        deviceUid: `E2E-TRDEV-${uniqueTag}`,
        busId,
        firmwareVersion: 'fix-1.0.0',
      },
    });
    if (!devRes.ok()) {
      throw new Error(`Failed creating fixture device: ${devRes.status()} ${await devRes.text()}`);
    }
    const devData = (
      (await devRes.json()) as {
        data: { id: string; deviceUid: string; apiKey: string };
      }
    ).data;
    deviceId = devData.id;

    const tripRes = await api.post('/api/v1/trips', {
      data: {
        busId,
        routeId: route.id,
        status: 'IN_PROGRESS',
      },
    });
    if (!tripRes.ok()) {
      throw new Error(`Failed starting fixture trip: ${tripRes.status()} ${await tripRes.text()}`);
    }
    tripId = ((await tripRes.json()) as { data: { id: string } }).data.id;

    // Interpolate ~1,300m (~54m / 5s = ~39 km/h) strictly along the PostGIS corridor
    const coords = interpolateCorridorPoints(route.geometry.coordinates, pointCount, 1300);
    const safeCap = Math.max(30, route.maxSpeedKmh - 12);
    const baseMs = Date.now() - (pointCount + 2) * 5000;
    let peakSpeed = 0;

    for (let i = 0; i < pointCount; i++) {
      const speed = Math.min(safeCap, 32 + (i % 7) * 2);
      if (speed > peakSpeed) peakSpeed = speed;

      const ingestRes = await ingestCtx.post('/api/v1/telemetry/ingest', {
        headers: {
          'X-Device-Id': devData.deviceUid,
          'X-Device-Key': devData.apiKey,
        },
        data: {
          recordedAt: new Date(baseMs + i * 5000).toISOString(),
          seq: i + 1,
          latitude: coords[i].lat,
          longitude: coords[i].lng,
          speedKmh: speed,
          heading: 25,
          accuracyMeters: 3.5,
          ignition: true,
        },
      });
      if (!ingestRes.ok()) {
        throw new Error(
          `Fixture telemetry ping ${i + 1} failed: ${ingestRes.status()} ${await ingestRes.text()}`,
        );
      }
    }

    const completeRes = await api.patch(`/api/v1/trips/${tripId}/complete`);
    if (!completeRes.ok()) {
      throw new Error(`Failed completing fixture trip: ${completeRes.status()}`);
    }

    // Isolate dashboard totals & Redis online/H3 counters before UI assertions begin
    await api.patch(`/api/v1/devices/${deviceId}`, { data: { status: 'REVOKED', busId: null } });
    await api.delete(`/api/v1/buses/${busId}`);

    return {
      tripId,
      busId,
      deviceId,
      fleetNumber,
      routeCode: route.code,
      pointCount,
      maxSpeedKmh: peakSpeed,
      expectedDistanceKmMin: 0.8,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
