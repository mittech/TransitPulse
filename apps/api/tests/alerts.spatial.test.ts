import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Spatial Alerts (Incident Grouping, Auto-Recovery & PostGIS Deviation)', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
  });

  it('groups repeated violations into one active incident and auto-resolves after 2 compliant pings', async () => {
    const dev = env.devices[0];
    const now = Date.now();

    // 1. Nominal point on TP-101 -> zero alerts
    const r1 = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(now - 25000).toISOString(),
        seq: 1,
        latitude: 22.9896,
        longitude: 72.4992,
        speedKmh: 45,
        heading: 10,
      })
      .expect(200);
    expect(r1.body.data.alertsTriggered).toBe(0);

    // 2. Overspeed + ~330m deviation off TP-101 -> creates 2 incidents
    const r2 = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(now - 20000).toISOString(),
        seq: 2,
        latitude: 22.9926,
        longitude: 72.4962,
        speedKmh: 82,
        heading: 10,
      })
      .expect(200);
    expect(r2.body.data.alertsTriggered).toBe(2);

    // 3. Repeated violation -> grouped into existing incidents (occurrenceCount=2, no duplicate rows)
    const r3 = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(now - 15000).toISOString(),
        seq: 3,
        latitude: 22.9927,
        longitude: 72.4962,
        speedKmh: 91,
        heading: 10,
      })
      .expect(200);
    expect(r3.body.data.alertsTriggered).toBe(0);

    const { accessToken: opToken } = await loginAs(
      env.ctx.app,
      'operator@transitpulse.local',
      'Operator@Transit2026!',
    );

    const listRes = await request(env.ctx.app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${opToken}`)
      .expect(200);

    expect(listRes.body.data).toHaveLength(2);
    const speedAlert = listRes.body.data.find((a: { type: string }) => a.type === 'OVERSPEED');
    expect(speedAlert.occurrenceCount).toBe(2);
    expect(speedAlert.measuredValue).toBe(91);

    // 4. Operator acknowledges deviation alert; overspeed remains OPEN
    const devAlert = listRes.body.data.find((a: { type: string }) => a.type === 'ROUTE_DEVIATION');
    await request(env.ctx.app)
      .patch(`/api/v1/alerts/${devAlert.id}/acknowledge`)
      .set('Authorization', `Bearer ${opToken}`)
      .expect(200);

    // 5. Two consecutive compliant pings on route -> triggers auto-recovery
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(now - 10000).toISOString(),
        seq: 4,
        latitude: 22.9896,
        longitude: 72.4992,
        speedKmh: 42,
        heading: 10,
      })
      .expect(200);

    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(now - 5000).toISOString(),
        seq: 5,
        latitude: 22.9898,
        longitude: 72.4993,
        speedKmh: 40,
        heading: 10,
      })
      .expect(200);

    const afterRecovery = await request(env.ctx.app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${opToken}`)
      .expect(200);

    for (const a of afterRecovery.body.data) {
      expect(a.status).toBe('RESOLVED');
      expect(a.autoResolved).toBe(true);
    }
  });

  it('skips prisma.alert.findFirst on compliant pings when no active Redis marker exists', async () => {
    const dev = env.devices[1];
    const stopOnRoute = await env.prisma.stop.findFirstOrThrow({
      where: { route: { code: dev.routeCode } },
      orderBy: { sequenceOrder: 'asc' },
    });

    const origFindFirst = env.prisma.alert.findFirst.bind(env.prisma.alert);
    let findFirstCalls = 0;
    Object.defineProperty(env.prisma.alert, 'findFirst', {
      value: (...args: unknown[]) => {
        findFirstCalls++;
        return (origFindFirst as (...a: unknown[]) => unknown)(...args);
      },
      configurable: true,
      writable: true,
    });

    try {
      const baseTime = Date.now() - 30_000;

      // 1. Compliant ping with no active incident -> 0 DB alert lookups
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime).toISOString(),
          seq: 1,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 35,
          heading: 90,
        })
        .expect(200);

      expect(findFirstCalls).toBe(0);

      // 2. Trigger overspeed incident -> sets alertActive marker for OVERSPEED
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime + 5000).toISOString(),
          seq: 2,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 88,
          heading: 90,
        })
        .expect(200);

      expect(await env.redis.exists(env.ctx.keys.alertActive(dev.busId, 'OVERSPEED'))).toBe(1);
      expect(await env.redis.exists(env.ctx.keys.alertActive(dev.busId, 'ROUTE_DEVIATION'))).toBe(
        0,
      );

      // 3. First compliant ping -> checks active OVERSPEED once (stays OPEN), skips ROUTE_DEVIATION
      findFirstCalls = 0;
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime + 10000).toISOString(),
          seq: 3,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 35,
          heading: 90,
        })
        .expect(200);
      expect(findFirstCalls).toBe(1);

      // 4. Second compliant ping -> hysteresis auto-resolves and clears marker
      findFirstCalls = 0;
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime + 15000).toISOString(),
          seq: 4,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 35,
          heading: 90,
        })
        .expect(200);
      expect(findFirstCalls).toBe(1);
      expect(await env.redis.exists(env.ctx.keys.alertActive(dev.busId, 'OVERSPEED'))).toBe(0);

      // 5. Subsequent compliant ping -> back to 0 DB lookups
      findFirstCalls = 0;
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime + 20000).toISOString(),
          seq: 5,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 35,
          heading: 90,
        })
        .expect(200);
      expect(findFirstCalls).toBe(0);
    } finally {
      Object.defineProperty(env.prisma.alert, 'findFirst', {
        value: origFindFirst,
        configurable: true,
        writable: true,
      });
    }
  });

  it('recreates active markers from DB after Redis flush so compliant pings still auto-resolve', async () => {
    const dev = env.devices[2];
    const stopOnRoute = await env.prisma.stop.findFirstOrThrow({
      where: { route: { code: dev.routeCode } },
      orderBy: { sequenceOrder: 'asc' },
    });
    const baseTime = Date.now() - 25_000;

    // 1. Trigger overspeed violation -> marker set with 24h TTL
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(baseTime).toISOString(),
        seq: 1,
        latitude: stopOnRoute.latitude,
        longitude: stopOnRoute.longitude,
        speedKmh: 85,
        heading: 90,
      })
      .expect(200);

    const markerKey = env.ctx.keys.alertActive(dev.busId, 'OVERSPEED');
    const ttl = await env.redis.ttl(markerKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60);

    // 2. Simulate Redis flush + startup marker sync from DB
    await env.redis.flushdb();
    expect(await env.redis.exists(markerKey)).toBe(0);

    const synced = await env.ctx.alertEngine.syncActiveMarkersFromDb();
    expect(synced).toBeGreaterThanOrEqual(1);
    expect(await env.redis.exists(markerKey)).toBe(1);

    // 3. Send 2 compliant pings -> alert must auto-resolve in DB
    for (let i = 1; i <= 2; i++) {
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(baseTime + i * 5000).toISOString(),
          seq: i + 1,
          latitude: stopOnRoute.latitude,
          longitude: stopOnRoute.longitude,
          speedKmh: 38,
          heading: 90,
        })
        .expect(200);
    }

    const alertAfter = await env.prisma.alert.findFirstOrThrow({
      where: { busId: dev.busId, type: 'OVERSPEED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(alertAfter.status).toBe('RESOLVED');
    expect(alertAfter.autoResolved).toBe(true);
  });

  it('renews alertActive marker TTL on compliant pings while the incident stays open', async () => {
    const dev = env.devices[3];
    const stopOnRoute = await env.prisma.stop.findFirstOrThrow({
      where: { route: { code: dev.routeCode } },
      orderBy: { sequenceOrder: 'asc' },
    });
    const baseTime = Date.now() - 20_000;

    // 1. Open an overspeed incident
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(baseTime).toISOString(),
        seq: 1,
        latitude: stopOnRoute.latitude,
        longitude: stopOnRoute.longitude,
        speedKmh: 84,
        heading: 90,
      })
      .expect(200);

    const markerKey = env.ctx.keys.alertActive(dev.busId, 'OVERSPEED');
    await env.redis.expire(markerKey, 60);
    expect(await env.redis.ttl(markerKey)).toBeLessThanOrEqual(60);

    // 2. Single compliant ping keeps incident OPEN (streak=1 < 2) and renews TTL to 24h
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(baseTime + 5000).toISOString(),
        seq: 2,
        latitude: stopOnRoute.latitude,
        longitude: stopOnRoute.longitude,
        speedKmh: 40,
        heading: 90,
      })
      .expect(200);

    const renewedTtl = await env.redis.ttl(markerKey);
    expect(renewedTtl).toBeGreaterThan(60);
    expect(renewedTtl).toBeLessThanOrEqual(24 * 60 * 60);

    const openAlert = await env.prisma.alert.findFirstOrThrow({
      where: { busId: dev.busId, type: 'OVERSPEED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(openAlert.status).toBe('OPEN');
  });
});
