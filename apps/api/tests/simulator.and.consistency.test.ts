import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { AHMEDABAD_SYNTHETIC_ROUTES } from '@transitpulse/shared';
import {
  advanceBusAlongRoute,
  interpolateOnRoute,
  parseSimulatorFlags,
  sendTelemetry,
  type BusSimState,
} from '../../simulator/src/runner.js';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Simulator Boundary, Offline Recovery & Cross-Endpoint Connectivity Consistency', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
  });

  it('reverses smoothly at simulator route terminals without teleportation jumps', () => {
    const waypoints = AHMEDABAD_SYNTHETIC_ROUTES[0].waypoints;
    const bus: BusSimState = {
      cred: {
        deviceUid: 'DEV-TEST',
        apiKey: 'key',
        busId: 'bus-1',
        fleetNumber: 'BUS-TP-001',
        routeCode: 'TP-101',
      },
      waypoints,
      progress: waypoints.length - 1.01,
      direction: 1,
      seq: 1,
      tickCount: 0,
      speedKmh: 45,
      offlineTicksRemaining: 0,
      deviateTicksRemaining: 0,
    };

    const before = interpolateOnRoute(bus.waypoints, bus.progress, bus.direction);
    advanceBusAlongRoute(bus, 45, 5000);
    const after = interpolateOnRoute(bus.waypoints, bus.progress, bus.direction);

    expect(bus.direction).toBe(-1);
    expect(bus.progress).toBeGreaterThan(0);
    expect(bus.progress).toBeLessThan(waypoints.length - 1);
    // Distance moved in 5s at 45 km/h should be < 80m
    const dLat = (after.lat - before.lat) * 111000;
    const dLng = (after.lng - before.lng) * 102000;
    expect(Math.hypot(dLat, dLng)).toBeLessThan(80);
  });

  it('keeps online counts identical across /tracking/live, /tracking/overview, /buses, /routes, and /heatmap/live during offline & recovery', async () => {
    const admin = await loginAs(env.ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');
    const auth = { Authorization: `Bearer ${admin.accessToken}` };

    // Bring 4 buses online
    for (let i = 0; i < 4; i++) {
      const dev = env.devices[i];
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date().toISOString(),
          seq: 1,
          latitude: 23.02 + i * 0.015,
          longitude: 72.52 + i * 0.01,
          speedKmh: 36,
          heading: 90,
        })
        .expect(200);
    }

    // Expire 1 bus TTL -> sweep offline
    await env.redis.del(env.ctx.keys.busTtl(env.devices[0].busId));
    const offlineIds = await env.ctx.offlineSweeper.sweepOnce();
    expect(offlineIds).toEqual([env.devices[0].busId]);

    const [liveRes, ovRes, busesRes, routesRes, heatRes] = await Promise.all([
      request(env.ctx.app).get('/api/v1/tracking/live').set(auth).expect(200),
      request(env.ctx.app).get('/api/v1/tracking/overview').set(auth).expect(200),
      request(env.ctx.app).get('/api/v1/buses?limit=100').set(auth).expect(200),
      request(env.ctx.app).get('/api/v1/routes').set(auth).expect(200),
      request(env.ctx.app).get('/api/v1/heatmap/live').set(auth).expect(200),
    ]);

    const liveOnline = liveRes.body.data.filter(
      (b: { status: string }) => b.status === 'ONLINE',
    ).length;
    const overviewOnline = ovRes.body.data.onlineBuses;
    const busesOnline = busesRes.body.data.filter(
      (b: { connectivityStatus: string }) => b.connectivityStatus === 'ONLINE',
    ).length;
    const routesOnlineSum = routesRes.body.data.reduce(
      (sum: number, r: { onlineBusCount: number }) => sum + r.onlineBusCount,
      0,
    );
    const heatOnline = heatRes.body.data.totalOnlineBuses;

    expect(liveOnline).toBe(3);
    expect(overviewOnline).toBe(3);
    expect(busesOnline).toBe(3);
    expect(routesOnlineSum).toBe(3);
    expect(heatOnline).toBe(3);

    // Recover bus 0 back online
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', env.devices[0].deviceUid)
      .set('X-Device-Key', env.devices[0].apiKey)
      .send({
        recordedAt: new Date(Date.now() + 2000).toISOString(),
        seq: 2,
        latitude: 23.025,
        longitude: 72.525,
        speedKmh: 38,
        heading: 90,
      })
      .expect(200);

    const ovRecovered = await request(env.ctx.app)
      .get('/api/v1/tracking/overview')
      .set(auth)
      .expect(200);
    expect(ovRecovered.body.data.onlineBuses).toBe(4);

    // Retiring an online bus immediately removes it from Redis online set and H3 heatmap (BUG-005)
    await request(env.ctx.app)
      .delete(`/api/v1/buses/${env.devices[0].busId}`)
      .set(auth)
      .expect(200);

    const [afterLive, afterHeat] = await Promise.all([
      request(env.ctx.app).get('/api/v1/tracking/live').set(auth).expect(200),
      request(env.ctx.app).get('/api/v1/heatmap/live').set(auth).expect(200),
    ]);
    const liveCount = afterLive.body.data.filter(
      (b: { status: string }) => b.status === 'ONLINE',
    ).length;
    const heatSum = afterHeat.body.data.cells.reduce(
      (sum: number, c: { busCount: number }) => sum + c.busCount,
      0,
    );
    expect(liveCount).toBe(3);
    expect(afterHeat.body.data.totalOnlineBuses).toBe(3);
    expect(heatSum).toBe(3);

    // GET /buses/:id should stay consistent with Redis live state for online buses
    const bus1Detail = await request(env.ctx.app)
      .get(`/api/v1/buses/${env.devices[1].busId}`)
      .set(auth)
      .expect(200);
    expect(bus1Detail.body.data.connectivityStatus).toBe('ONLINE');

    // PATCH /routes/:id should immediately invalidate cached deviceAuth limits
    const bus1RouteId = bus1Detail.body.data.assignedRouteId as string;
    await request(env.ctx.app)
      .patch(`/api/v1/routes/${bus1RouteId}`)
      .set(auth)
      .send({ maxSpeedKmh: 75 })
      .expect(200);
    const cachedExists = await env.redis.exists(env.ctx.keys.deviceAuth(env.devices[1].deviceUid));
    expect(cachedExists).toBe(0);

    // POST /trips rejects creating a duplicate IN_PROGRESS trip on the same bus
    const activeTripRes = await request(env.ctx.app)
      .post('/api/v1/trips')
      .set(auth)
      .send({ busId: env.devices[1].busId, routeId: bus1RouteId, status: 'IN_PROGRESS' });
    expect([201, 409]).toContain(activeTripRes.status);
    if (activeTripRes.status === 201) {
      await request(env.ctx.app)
        .post('/api/v1/trips')
        .set(auth)
        .send({ busId: env.devices[1].busId, routeId: bus1RouteId, status: 'IN_PROGRESS' })
        .expect(409);
    }
  });

  it('parses --faults CLI & npm_config_faults flags and retries transient API failures with backoff', async () => {
    expect(parseSimulatorFlags(['node', 'runner.ts', '--faults'], {})).toEqual({
      enableFaults: true,
      once: false,
      ephemeral: false,
    });
    expect(parseSimulatorFlags(['node', 'runner.ts'], { npm_config_faults: 'true' })).toEqual({
      enableFaults: true,
      once: false,
      ephemeral: false,
    });

    let calls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'temporary' }), { status: 503 });
      }
      return new Response(JSON.stringify({ data: { status: 'processed' } }), { status: 200 });
    }) as typeof fetch;

    try {
      const result = await sendTelemetry(
        'http://127.0.0.1:4000',
        env.devices[2],
        {
          recordedAt: new Date().toISOString(),
          seq: 101,
          latitude: 23.025,
          longitude: 72.571,
          speedKmh: 35,
          heading: 90,
        },
        { maxRetries: 2, baseDelayMs: 10 },
      );
      expect(calls).toBe(2);
      expect(result.status).toBe('processed');
      expect(result.attempts).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
