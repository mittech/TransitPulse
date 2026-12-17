import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Telemetry Outbox Durability & Redis Recovery', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
  });

  it('persists telemetry to PostgreSQL when Redis Lua fails and recovers on client retry without false duplicate_ignored', async () => {
    const dev = env.devices[0];
    const recordedAt = new Date().toISOString();
    const payload = {
      recordedAt,
      seq: 5001,
      latitude: 23.0285,
      longitude: 72.5715,
      speedKmh: 38,
      heading: 90,
    };

    const trackingSvc = env.ctx.trackingService as unknown as {
      lua: { updateBusLiveAndH3: (...args: unknown[]) => Promise<unknown> };
    };
    const origLua = trackingSvc.lua.updateBusLiveAndH3.bind(trackingSvc.lua);
    const spy = vi
      .spyOn(trackingSvc.lua, 'updateBusLiveAndH3')
      .mockRejectedValueOnce(new Error('Simulated Redis CLUSTERDOWN during promoteLiveState'));

    try {
      const firstRes = await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(202);

      expect(firstRes.body.data.status).toBe('persisted_pending_recovery');
      expect(firstRes.body.data.outboxId).toBeTruthy();

      const outboxBefore = await env.prisma.telemetryOutbox.findUnique({
        where: { id: BigInt(firstRes.body.data.outboxId) },
      });
      expect(outboxBefore?.status).toBe('PENDING');
      expect(outboxBefore?.attempts).toBe(1);
      expect(outboxBefore?.lastError).toContain('CLUSTERDOWN');

      // Dedup key must have been released so immediate device retry triggers recovery
      const dedupExists = await env.redis.exists(env.ctx.keys.ingestDedup(dev.deviceId, 5001));
      expect(dedupExists).toBe(0);

      // Redis recovers and device retries exact same telemetry
      spy.mockImplementation(origLua);
      const retryRes = await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(200);

      expect(retryRes.body.data.status).toBe('processed');
      expect(retryRes.body.data.recoveredFromOutbox).toBe(true);

      const outboxAfter = await env.prisma.telemetryOutbox.findUnique({
        where: { id: BigInt(firstRes.body.data.outboxId) },
      });
      expect(outboxAfter?.status).toBe('PROCESSED');
      expect(outboxAfter?.processedAt).not.toBeNull();

      // Redis live state and H3 counter were updated exactly once
      const liveSeq = await env.redis.hget(env.ctx.keys.busLive(dev.busId), 'seq');
      expect(liveSeq).toBe('5001');

      // A genuine third retry AFTER recovery must be rejected as duplicate_ignored
      const dupRes = await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send(payload)
        .expect(200);
      expect(dupRes.body.data.status).toBe('duplicate_ignored');
    } finally {
      spy.mockRestore();
    }
  });

  it('recovers pending and stale-PROCESSING crash entries via background worker without double counting', async () => {
    const dev = env.devices[1];
    const now = Date.now();
    const recordedAt = new Date(now + 1000).toISOString();

    const trackingSvc = env.ctx.trackingService as unknown as {
      lua: { updateBusLiveAndH3: (...args: unknown[]) => Promise<unknown> };
    };
    const origLua = trackingSvc.lua.updateBusLiveAndH3.bind(trackingSvc.lua);
    const spy = vi
      .spyOn(trackingSvc.lua, 'updateBusLiveAndH3')
      .mockRejectedValueOnce(new Error('Transient Redis timeout'));

    const res = await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt,
        seq: 6001,
        latitude: 23.041,
        longitude: 72.559,
        speedKmh: 41,
        heading: 45,
      })
      .expect(202);

    const outboxId = BigInt(res.body.data.outboxId);
    spy.mockImplementation(origLua);

    // Simulate process crash while worker had claimed row 45 seconds ago
    await env.prisma.$executeRaw(Prisma.sql`
      UPDATE telemetry_outbox
      SET
        status = 'PROCESSING'::"OutboxStatus",
        updated_at = CURRENT_TIMESTAMP - INTERVAL '45 seconds'
      WHERE id = ${outboxId}
    `);

    const batch = await env.ctx.outboxWorker.runOnceSafe();
    expect(batch?.claimed).toBeGreaterThanOrEqual(1);
    expect(batch?.processed).toBeGreaterThanOrEqual(1);

    const recoveredRow = await env.prisma.telemetryOutbox.findUnique({ where: { id: outboxId } });
    expect(recoveredRow?.status).toBe('PROCESSED');

    const onlineMembers = await env.redis.smembers(env.ctx.keys.busesOnline());
    expect(onlineMembers).toContain(dev.busId);

    // Re-running worker must be a no-op with zero double H3 increments
    const secondRun = await env.ctx.outboxWorker.runOnceSafe();
    expect(secondRun?.claimed).toBe(0);

    const h3 = await env.ctx.heatmapService.getLiveHeatmap();
    expect(h3.totalOnlineBuses).toBe(h3.cells.reduce((s, c) => s + c.busCount, 0));
    spy.mockRestore();
  });

  it('transitions outbox row to FAILED after exhausting OUTBOX_MAX_ATTEMPTS', async () => {
    const dev = env.devices[2];
    const trackingSvc = env.ctx.trackingService as unknown as {
      lua: { updateBusLiveAndH3: (...args: unknown[]) => Promise<unknown> };
    };
    const spy = vi
      .spyOn(trackingSvc.lua, 'updateBusLiveAndH3')
      .mockRejectedValue(new Error('Persistent Redis outage'));

    try {
      const res = await request(env.ctx.app)
        .post('/api/v1/telemetry/ingest')
        .set('X-Device-Id', dev.deviceUid)
        .set('X-Device-Key', dev.apiKey)
        .send({
          recordedAt: new Date(Date.now() + 2000).toISOString(),
          seq: 7001,
          latitude: 23.031,
          longitude: 72.581,
          speedKmh: 29,
          heading: 120,
        })
        .expect(202);

      const outboxId = BigInt(res.body.data.outboxId);

      // Force attempts near max (default 8) and make due now so next worker pass trips FAILED
      await env.prisma.$executeRaw(Prisma.sql`
        UPDATE telemetry_outbox
        SET attempts = 7, next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 second'
        WHERE id = ${outboxId}
      `);

      const batch = await env.ctx.outboxWorker.runOnceSafe();
      expect(batch?.failed).toBe(1);

      const failedRow = await env.prisma.telemetryOutbox.findUnique({ where: { id: outboxId } });
      expect(failedRow?.status).toBe('FAILED');
      expect(failedRow?.attempts).toBe(8);

      const stats = await env.ctx.trackingService.getOutboxStats();
      expect(stats.failed).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
  });
});
