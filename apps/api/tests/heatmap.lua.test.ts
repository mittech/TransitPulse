import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('H3 Atomic Heatmap Counters & Offline Sweeper Reconciliation', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
  });

  it('maintains exact SUM(h3_counts) === SCARD(buses_online) across concurrent moves and offline expiry', async () => {
    const now = Date.now();

    // Send 10 concurrent bus updates across distinct Ahmedabad positions
    await Promise.all(
      env.devices.slice(0, 10).map((dev, idx) =>
        request(env.ctx.app)
          .post('/api/v1/telemetry/ingest')
          .set('X-Device-Id', dev.deviceUid)
          .set('X-Device-Key', dev.apiKey)
          .send({
            recordedAt: new Date(now + idx * 10).toISOString(),
            seq: 1,
            latitude: 23.0 + idx * 0.012,
            longitude: 72.5 + idx * 0.01,
            speedKmh: 35,
            heading: 90,
          })
          .expect(200),
      ),
    );

    // Move first 5 buses to a new H3 hex concurrently
    await Promise.all(
      env.devices.slice(0, 5).map((dev, idx) =>
        request(env.ctx.app)
          .post('/api/v1/telemetry/ingest')
          .set('X-Device-Id', dev.deviceUid)
          .set('X-Device-Key', dev.apiKey)
          .send({
            recordedAt: new Date(now + 5000 + idx * 10).toISOString(),
            seq: 2,
            latitude: 23.08,
            longitude: 72.58,
            speedKmh: 40,
            heading: 180,
          })
          .expect(200),
      ),
    );

    const onlineCount = await env.redis.scard(env.ctx.keys.busesOnline());
    expect(onlineCount).toBe(10);

    const h3Snapshot = await env.ctx.heatmapService.getLiveHeatmap();
    const totalCounted = h3Snapshot.cells.reduce((acc, c) => acc + c.busCount, 0);
    expect(totalCounted).toBe(10);

    // Expire TTL for 2 buses manually and run offline sweeper
    await env.redis.del(
      env.ctx.keys.busTtl(env.devices[0].busId),
      env.ctx.keys.busTtl(env.devices[1].busId),
    );

    const markedOffline = await env.ctx.offlineSweeper.sweepOnce();
    expect(markedOffline).toHaveLength(2);

    const onlineAfter = await env.redis.scard(env.ctx.keys.busesOnline());
    expect(onlineAfter).toBe(8);

    const h3After = await env.ctx.heatmapService.getLiveHeatmap();
    const totalAfter = h3After.cells.reduce((acc, c) => acc + c.busCount, 0);
    expect(totalAfter).toBe(8);

    // Inject artificial drift into H3 counters and verify reconciler self-heals
    await env.redis.hset(env.ctx.keys.h3Counts(), '883da18967fffff', '99');
    const report = await env.ctx.heatmapService.reconcile();
    expect(report.totalAfter).toBe(8);
    expect(report.removedOrphanCells + report.repairedCells).toBeGreaterThan(0);

    const healed = await env.ctx.heatmapService.getLiveHeatmap();
    expect(healed.cells.reduce((acc, c) => acc + c.busCount, 0)).toBe(8);
  });

  it('preserves exact H3 counts when concurrent telemetry runs simultaneously with atomic reconcile()', async () => {
    const baseTime = Date.now() + 10_000;

    // Interleave concurrent bus position moves AND multiple parallel reconcile() calls
    await Promise.all([
      ...env.devices.slice(0, 12).map((dev, idx) =>
        request(env.ctx.app)
          .post('/api/v1/telemetry/ingest')
          .set('X-Device-Id', dev.deviceUid)
          .set('X-Device-Key', dev.apiKey)
          .send({
            recordedAt: new Date(baseTime + idx * 15).toISOString(),
            seq: 500 + idx,
            latitude: 23.02 + (idx % 4) * 0.015,
            longitude: 72.55 + Math.floor(idx / 4) * 0.015,
            speedKmh: 36,
            heading: 270,
          })
          .expect(200),
      ),
      env.ctx.heatmapService.reconcile(),
      env.ctx.heatmapService.reconcile(),
    ]);

    // Send a stale out-of-order ping and verify it cannot regress H3 count or overwrite live state
    const dev0 = env.devices[0];
    const staleRes = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev0.deviceUid)
      .set('X-Device-Key', dev0.apiKey)
      .send({
        recordedAt: new Date(baseTime - 15_000).toISOString(),
        seq: 499,
        latitude: 23.099,
        longitude: 72.649,
        speedKmh: 20,
        heading: 0,
      })
      .expect(202);
    expect(staleRes.body.data.status).toBe('out_of_order_archived');

    // Run final reconcile and confirm exact parity: SUM(h3) === SCARD(online) >= 12, zero negative cells
    const post = await env.ctx.heatmapService.reconcile();
    const snap = await env.ctx.heatmapService.getLiveHeatmap();
    const sumCells = snap.cells.reduce((acc, c) => acc + c.busCount, 0);

    expect(post.onlineBusCount).toBe(12);
    expect(sumCells).toBe(12);
    expect(snap.cells.every((c) => c.busCount > 0)).toBe(true);
  });
});
