import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupTestEnv, type TestEnv } from './helpers/test-harness.js';
import { createApp } from '../src/app.js';
import { createNoopRealtimePublisher } from '../src/infrastructure/realtime.js';

describe('GPS Ingestion, Deduplication & Out-of-Order Handling', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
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

    // Verify Redis live state STILL holds tNew coordinates (did not regress!) and H3 count stayed 1
    const liveHash = await env.redis.hgetall(env.ctx.keys.busLive(dev.busId));
    expect(Number(liveHash.latitude)).toBeCloseTo(23.0278, 4);
    expect(liveHash.lastRecordedAt).toBe(tNew);
    const h3Snap = await env.ctx.heatmapService.getLiveHeatmap();
    expect(h3Snap.cells.reduce((acc, c) => acc + c.busCount, 0)).toBe(1);

    // 4. Direct Lua stale-guard check (simulating concurrent race bypassing TS pre-check)
    const { createLuaScriptRunner } = await import('../src/infrastructure/redis.js');
    const lua = createLuaScriptRunner(env.redis);
    const staleRes = await lua.updateBusLiveAndH3(
      [
        env.ctx.keys.busLive(dev.busId),
        env.ctx.keys.busTtl(dev.busId),
        env.ctx.keys.busesOnline(),
        env.ctx.keys.busH3(dev.busId),
        env.ctx.keys.h3Counts(),
      ],
      [
        dev.busId,
        dev.fleetNumber,
        'SIM',
        '',
        '',
        '',
        '',
        '22.9500',
        '72.4500',
        '15',
        '45',
        '98',
        '8842ceb533fffff',
        tOld,
        new Date().toISOString(),
        '20',
        'true',
      ],
    );
    expect(staleRes[0]).toBe(-1);
    const afterLuaLive = await env.redis.hgetall(env.ctx.keys.busLive(dev.busId));
    expect(Number(afterLuaLive.latitude)).toBeCloseTo(23.0278, 4);
    expect(afterLuaLive.lastRecordedAt).toBe(tNew);
    const h3AfterLua = await env.ctx.heatmapService.getLiveHeatmap();
    expect(h3AfterLua.cells.reduce((acc, c) => acc + c.busCount, 0)).toBe(1);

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

  it('releases dedup key on transient DB error so retry with same seq succeeds', async () => {
    const dev = env.devices[2];
    const payload = {
      recordedAt: new Date().toISOString(),
      seq: 777,
      latitude: 23.025,
      longitude: 72.575,
      speedKmh: 33,
      heading: 90,
    };

    const origQueryRaw = env.prisma.$queryRaw.bind(env.prisma);
    let failOnce = true;
    Object.defineProperty(env.prisma, '$queryRaw', {
      value: (...args: unknown[]) => {
        if (failOnce) {
          failOnce = false;
          return Promise.reject(new Error('Simulated transient DB error'));
        }
        return (origQueryRaw as (...a: unknown[]) => unknown)(...args);
      },
      configurable: true,
    });

    try {
      await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(500);

      const retryRes = await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(200);

      expect(retryRes.body.data.status).toBe('processed');
    } finally {
      delete (env.prisma as unknown as Record<string, unknown>).$queryRaw;
    }
  });

  it('does not let spoofed X-Device-Id requests exhaust authenticated device rate limit', async () => {
    const dev = env.devices[3];
    const rlCtx = createApp({
      prisma: env.prisma,
      redis: env.redis,
      realtime: createNoopRealtimePublisher(),
      redisPrefix: 'tp_test_rl:',
      disableRateLimit: false,
    });

    try {
      const payload = {
        recordedAt: new Date().toISOString(),
        seq: 901,
        latitude: 23.03,
        longitude: 72.58,
        speedKmh: 28,
        heading: 180,
      };

      // Exceed the old 120/min per-device quota using spoofed X-Device-Id & bad key
      for (let i = 0; i < 125; i++) {
        await request(rlCtx.app)
          .post('/api/v1/telemetry/ingest')
          .set('X-Device-Id', dev.deviceUid)
          .set('X-Device-Key', 'invalid-spoofed-key')
          .send(payload)
          .expect(401);
      }

      // Post-auth device limiter must still have zero keys for this device
      const deviceKeysBefore = await env.redis.keys('tp_test_rl:rl:ingest-device:*');
      expect(deviceKeysBefore).toHaveLength(0);

      // Legitimate device ping still succeeds (quota intact) and populates device-id bucket
      const validRes = await request(rlCtx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(200);

      expect(validRes.body.data.status).toBe('processed');
      const deviceKeysAfter = await env.redis.keys('tp_test_rl:rl:ingest-device:*');
      expect(deviceKeysAfter).toHaveLength(1);
    } finally {
      rlCtx.offlineSweeper.stop();
    }
  });

  it('purges telemetry_points older than retention window in batches while keeping recent rows', async () => {
    const dev = env.devices[4];
    const dbDevice = await env.prisma.gpsDevice.findUniqueOrThrow({
      where: { deviceUid: dev.deviceUid },
    });

    const recentCountBefore = await env.prisma.telemetryPoint.count();

    for (let i = 0; i < 3; i++) {
      const oldTs = new Date(Date.now() - (31 + i) * 86_400_000);
      await env.prisma.$executeRaw`
        INSERT INTO telemetry_points (
          bus_id, device_id, seq, recorded_at, latitude, longitude, location, speed_kmh, heading, h3_res8
        ) VALUES (
          ${dev.busId}::uuid, ${dbDevice.id}::uuid, ${1000 + i}, ${oldTs},
          23.0225, 72.5714, ST_SetSRID(ST_MakePoint(72.5714, 23.0225), 4326), 25, 0, '883d8242c9fffff'
        )
      `;
    }

    const deleted = await env.ctx.telemetryRetentionJob.purgeExpiredOnce(30, 2);
    expect(deleted).toBe(3);

    const remainingCount = await env.prisma.telemetryPoint.count();
    expect(remainingCount).toBe(recentCountBefore);
  });

  it('returns 413 PAYLOAD_TOO_LARGE instead of 500 when body exceeds 100kb limit', async () => {
    const dev = env.devices[4];
    const res = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date().toISOString(),
        seq: 1999,
        latitude: 23.0225,
        longitude: 72.5714,
        speedKmh: 25,
        heading: 0,
        pad: 'x'.repeat(105_000),
      })
      .expect(413);

    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
