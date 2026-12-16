import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Spatial Alerts (Incident Grouping, Auto-Recovery & PostGIS Deviation)', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await env.cleanup();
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
});
