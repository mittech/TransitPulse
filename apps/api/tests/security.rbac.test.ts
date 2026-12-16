import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Security, RBAC Matrix, Refresh Rotation & Device Key Revocation', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('enforces RBAC across VIEWER, OPERATOR, and ADMIN roles', async () => {
    const admin = await loginAs(env.ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');
    const op = await loginAs(env.ctx.app, 'operator@transitpulse.local', 'Operator@Transit2026!');
    const viewer = await loginAs(env.ctx.app, 'viewer@transitpulse.local', 'Viewer@Transit2026!');

    // Unauthenticated denied
    await request(env.ctx.app).get('/api/v1/buses').expect(401);

    // VIEWER can read fleet/live, denied mutations & audit logs
    await request(env.ctx.app)
      .get('/api/v1/buses')
      .set('Authorization', `Bearer ${viewer.accessToken}`)
      .expect(200);

    await request(env.ctx.app)
      .post('/api/v1/buses')
      .set('Authorization', `Bearer ${viewer.accessToken}`)
      .send({ fleetNumber: 'BUS-X-1', registrationPlate: 'GJ-01-X-1', model: 'Test', capacity: 40 })
      .expect(403);

    await request(env.ctx.app)
      .get('/api/v1/audit-logs')
      .set('Authorization', `Bearer ${viewer.accessToken}`)
      .expect(403);

    // OPERATOR can create bus, denied device provisioning & audit logs
    await request(env.ctx.app)
      .post('/api/v1/buses')
      .set('Authorization', `Bearer ${op.accessToken}`)
      .send({ fleetNumber: 'BUS-OP-99', registrationPlate: 'GJ-01-SIM-9999', model: 'Sim', capacity: 45 })
      .expect(201);

    await request(env.ctx.app)
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${op.accessToken}`)
      .send({ deviceUid: 'DEV-OP-99' })
      .expect(403);

    await request(env.ctx.app)
      .get('/api/v1/audit-logs')
      .set('Authorization', `Bearer ${op.accessToken}`)
      .expect(403);

    // ADMIN can access audit logs and rotate device keys
    const auditRes = await request(env.ctx.app)
      .get('/api/v1/audit-logs')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(auditRes.body.data.length).toBeGreaterThan(0);

    // Failed login for admin email must NEVER be attributed to the ADMIN actor
    await request(env.ctx.app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@transitpulse.local', password: 'WrongPassword123!' })
      .expect(401);

    const failedAuditRes = await request(env.ctx.app)
      .get('/api/v1/audit-logs?action=AUTH_LOGIN_FAILED')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    expect(failedAuditRes.body.data.length).toBeGreaterThan(0);
    const latestFail = failedAuditRes.body.data[0];
    expect(latestFail.actorUserId).toBeNull();
    expect(latestFail.actorRole).toBe('ANONYMOUS');
    expect(latestFail.metadata.attemptedEmail).toBe('admin@transitpulse.local');
  });

  it('detects refresh token reuse and revokes token family', async () => {
    const first = await loginAs(env.ctx.app, 'viewer@transitpulse.local', 'Viewer@Transit2026!');

    // Rotate once -> succeeds
    const rotated = await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(200);

    // Reusing old refresh token -> fails & revokes entire family
    await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(401);

    // Even the newly rotated token from that compromised family is now rejected
    await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.body.data.refreshToken })
      .expect(401);
  });

  it('immediately invalidates old device key on rotation', async () => {
    const admin = await loginAs(env.ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');
    const dev = env.devices[2];

    const devicesRes = await request(env.ctx.app)
      .get('/api/v1/devices')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const target = devicesRes.body.data.find((d: { deviceUid: string }) => d.deviceUid === dev.deviceUid);

    // Warm auth cache with valid ping
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date().toISOString(),
        seq: 1,
        latitude: 23.0225,
        longitude: 72.5714,
        speedKmh: 30,
        heading: 90,
      })
      .expect(200);

    // Rotate key
    const rotRes = await request(env.ctx.app)
      .post(`/api/v1/devices/${target.id}/rotate-key`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    const newKey = rotRes.body.data.apiKey as string;

    // Old key must fail immediately despite Redis auth cache
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date(Date.now() + 1000).toISOString(),
        seq: 2,
        latitude: 23.0225,
        longitude: 72.5714,
        speedKmh: 30,
        heading: 90,
      })
      .expect(401);

    // New key succeeds
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', newKey)
      .send({
        recordedAt: new Date(Date.now() + 2000).toISOString(),
        seq: 3,
        latitude: 23.0225,
        longitude: 72.5714,
        speedKmh: 30,
        heading: 90,
      })
      .expect(200);
  });
});
