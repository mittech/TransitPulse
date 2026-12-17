import request from 'supertest';
import jwt from 'jsonwebtoken';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';
import { createApp } from '../src/app.js';
import { createNoopRealtimePublisher } from '../src/infrastructure/realtime.js';
import { getEnv, resetEnvCache } from '../src/config/env.js';

describe('Security, RBAC Matrix, Refresh Rotation & Device Key Revocation', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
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
      .send({
        fleetNumber: 'BUS-OP-99',
        registrationPlate: 'GJ-01-SIM-9999',
        model: 'Sim',
        capacity: 45,
      })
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

  it('detects refresh token reuse and revokes token family without exposing refreshToken in JSON', async () => {
    const loginRes = await request(env.ctx.app)
      .post('/api/v1/auth/login')
      .send({ email: 'viewer@transitpulse.local', password: 'Viewer@Transit2026!' })
      .expect(200);
    expect(loginRes.body.data.refreshToken).toBeUndefined();
    const firstCookies = loginRes.headers['set-cookie'];
    expect(firstCookies).toBeDefined();

    // Rotate once via httpOnly cookie -> succeeds and omits refreshToken from JSON
    const rotated = await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', firstCookies)
      .send({})
      .expect(200);
    expect(rotated.body.data.refreshToken).toBeUndefined();
    const rotatedCookies = rotated.headers['set-cookie'];

    // Reusing old refresh cookie -> fails & revokes entire family
    await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', firstCookies)
      .send({})
      .expect(401);

    // Even the newly rotated cookie from that compromised family is now rejected
    await request(env.ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', rotatedCookies)
      .send({})
      .expect(401);
  });

  it('allows only one parallel refresh call to succeed and revokes the family on race', async () => {
    const first = await loginAs(env.ctx.app, 'viewer@transitpulse.local', 'Viewer@Transit2026!');

    const [resA, resB] = await Promise.all([
      request(env.ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }),
      request(env.ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: first.refreshToken }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);

    const loser = resA.status === 401 ? resA : resB;
    expect(loser.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    // Only one replacement token exists in the family and it was revoked by reuse detection
    const winner = resA.status === 200 ? resA : resB;
    const winnerCookies = winner.headers['set-cookie'];
    const agent = request(env.ctx.app).post('/api/v1/auth/refresh');
    if (winnerCookies) {
      agent.set('Cookie', winnerCookies);
    }
    await agent.expect(401);
  });

  it('immediately invalidates old device key on rotation', async () => {
    const admin = await loginAs(env.ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');
    const dev = env.devices[2];

    const devicesRes = await request(env.ctx.app)
      .get('/api/v1/devices')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);

    const target = devicesRes.body.data.find(
      (d: { deviceUid: string }) => d.deviceUid === dev.deviceUid,
    );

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

  it('pins JWT algorithm to HS256 and enforces IP login rate limit with trust proxy', async () => {
    const appEnv = getEnv();
    const hs512Token = jwt.sign(
      {
        sub: '00000000-0000-0000-0000-000000000001',
        email: 'admin@transitpulse.local',
        role: 'ADMIN',
      },
      appEnv.JWT_ACCESS_SECRET,
      { algorithm: 'HS512', expiresIn: '5m' },
    );

    await request(env.ctx.app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${hs512Token}`)
      .expect(401);

    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = '1';
    resetEnvCache();
    const rlCtx = createApp({
      prisma: env.prisma,
      redis: env.redis,
      realtime: createNoopRealtimePublisher(),
      redisPrefix: 'tp_test_auth_rl:',
      disableRateLimit: false,
    });

    try {
      for (let i = 0; i < 100; i++) {
        await request(rlCtx.app)
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '203.0.113.55')
          .send({ email: `user${i}@transitpulse.local`, password: '123' })
          .expect(400);
      }

      // 101st attempt from same forwarded IP hits IP-only login limiter even for a new email
      await request(rlCtx.app)
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.55')
        .send({ email: 'brandnew@transitpulse.local', password: '123' })
        .expect(429);

      // Different forwarded IP is still allowed (proves trust proxy is active)
      await request(rlCtx.app)
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.56')
        .send({ email: 'brandnew@transitpulse.local', password: '123' })
        .expect(400);
    } finally {
      rlCtx.offlineSweeper.stop();
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
      resetEnvCache();
    }
  });
});
