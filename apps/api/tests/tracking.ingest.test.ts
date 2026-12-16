import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('GPS Ingestion, Deduplication & Out-of-Order Handling', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('rejects missing or invalid device credentials', async () => {
    const payload = {
      recordedAt: new Date().toISOString(),
      seq: 1,
      latitude: 23.0278,
      longitude: 72.5068,
      speedKmh: 35,
      heading: 90,
    };

    await request(env.ctx.app).post('/api/v1/telemetry/ingest').send(payload).expect(401);

    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', env.devices[0].deviceUid)
      .set('X-Device-Key', 'wrong_key')
      .send(payload)
      .expect(401);
  });

  it('rejects malformed coordinates and future timestamps via Zod', async () => {
    const dev = env.devices[0];
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date().toISOString(),
        seq: 1,
        latitude: 120,
        longitude: 72.5,
        speedKmh: 30,
        heading: 45,
      })
      .expect(400);

    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(Date.now() + 120_000).toISOString(),
        seq: 2,
        latitude: 23.02,
        longitude: 72.5,
        speedKmh: 30,
        heading: 45,
      })
      .expect(400);
  });

  it('processes valid ping, suppresses duplicates, and archives out-of-order without regressing Redis live state', async () => {
    const dev = env.devices[0];
    const tNew = new Date(Date.now() - 2000).toISOString();
    const tOld = new Date(Date.now() - 15000).toISOString();

    // 1. Valid in-order ping at tNew
    const res1 = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: tNew,
        seq: 100,
        latitude: 23.0278,
        longitude: 72.5068,
        speedKmh: 41.2,
        heading: 180,
      })
      .expect(200);

    expect(res1.body.data.status).toBe('processed');
    expect(res1.body.data.connectivity).toBe('ONLINE');

    // 2. Duplicate retry of seq=100
    const resDup = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: tNew,
        seq: 100,
        latitude: 23.0278,
        longitude: 72.5068,
        speedKmh: 41.2,
        heading: 180,
      })
      .expect(200);

    expect(resDup.body.data.status).toBe('duplicate_ignored');

    // 3. Delayed out-of-order frame (tOld < tNew) at a different location
    const resOoo = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: tOld,
        seq: 99,
        latitude: 22.9896,
        longitude: 72.4992,
        speedKmh: 22.0,
        heading: 90,
      })
      .expect(202);

    expect(resOoo.body.data.status).toBe('out_of_order_archived');

    // Verify Redis live state STILL holds tNew coordinates (did not regress!)
    const liveHash = await env.redis.hgetall(env.ctx.keys.busLive(dev.busId));
    expect(Number(liveHash.latitude)).toBeCloseTo(23.0278, 4);
    expect(liveHash.lastRecordedAt).toBe(tNew);

    // Verify PostgreSQL holds both rows (one in-order, one out-of-order)
    const rows = await env.prisma.telemetryPoint.findMany({
      where: { busId: dev.busId },
      orderBy: { recordedAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0].isOutOfOrder).toBe(true);
    expect(rows[1].isOutOfOrder).toBe(false);
  });

  it('excludes unrealistic teleportation jumps from trip distance while preserving raw telemetry', async () => {
    const dev = env.devices[1];
    const t1 = new Date(Date.now() - 10000).toISOString();
    const t2 = new Date(Date.now() - 5000).toISOString();
    const t3 = new Date(Date.now()).toISOString();

    // 1. Valid initial point
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: t1,
        seq: 1,
        latitude: 23.0018,
        longitude: 72.5514,
        speedKmh: 36,
        heading: 20,
      })
      .expect(200);

    // 2. Valid 5s step (~50m -> ~36 km/h)
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: t2,
        seq: 2,
        latitude: 23.00225,
        longitude: 72.5514,
        speedKmh: 36,
        heading: 20,
      })
      .expect(200);

    // 3. Teleportation jump (~15 km in 5s!)
    const jumpRes = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: t3,
        seq: 3,
        latitude: 23.13,
        longitude: 72.62,
        speedKmh: 40,
        heading: 20,
      })
      .expect(200);

    expect(jumpRes.body.data.distanceExcluded).toBe(true);

    const trip = await env.prisma.trip.findFirst({
      where: { busId: dev.busId, status: 'IN_PROGRESS' },
    });
    // Should only count ~50m, NOT 15,000m
    expect(trip?.distanceMeters).toBeGreaterThan(40);
    expect(trip?.distanceMeters).toBeLessThan(150);

    // All 3 raw points preserved with jump flagged in raw_meta
    const pts = await env.prisma.telemetryPoint.findMany({
      where: { busId: dev.busId },
      orderBy: { recordedAt: 'asc' },
    });
    expect(pts).toHaveLength(3);
    expect((pts[2].rawMeta as Record<string, unknown>)?.distanceExcluded).toBe(true);
  });
});
