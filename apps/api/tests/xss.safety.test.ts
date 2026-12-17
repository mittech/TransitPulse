import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Stored XSS Payload Validation Guards', () => {
  let env: TestEnv;

  beforeAll(async () => {
    env = await setupTestEnv();
  });

  afterAll(async () => {
    await (env as TestEnv | undefined)?.cleanup();
  });

  it('rejects HTML/script injection payloads across fleet, devices, routes, and users endpoints', async () => {
    const admin = await loginAs(env.ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');

    const busRes = await request(env.ctx.app)
      .post('/api/v1/buses')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        fleetNumber: '<img src=x onerror=alert(1)>',
        registrationPlate: 'GJ-01-XSS-1',
        model: 'Sim Bus',
        capacity: 40,
      })
      .expect(400);
    expect(busRes.body.error.code).toBe('VALIDATION_ERROR');

    const devRes = await request(env.ctx.app)
      .post('/api/v1/devices')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        deviceUid: '<script>alert(1)</script>',
        firmwareVersion: 'SIM-v1.0',
      })
      .expect(400);
    expect(devRes.body.error.code).toBe('VALIDATION_ERROR');

    const routeRes = await request(env.ctx.app)
      .post('/api/v1/routes')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        code: 'XSS-1',
        name: '<svg onload=alert(1)>Route',
        colorHex: '#0EA5E9',
        waypoints: [
          [23.01, 72.51],
          [23.02, 72.52],
        ],
        stops: [
          { sequenceOrder: 1, name: 'Stop 1', latitude: 23.01, longitude: 72.51 },
          { sequenceOrder: 2, name: '<script>Stop 2</script>', latitude: 23.02, longitude: 72.52 },
        ],
      })
      .expect(400);
    expect(routeRes.body.error.code).toBe('VALIDATION_ERROR');

    const userRes = await request(env.ctx.app)
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .send({
        email: 'xss-user@transitpulse.local',
        password: 'ValidPassword123!',
        fullName: '<img src=x onerror=alert(1)>',
        role: 'VIEWER',
      })
      .expect(400);
    expect(userRes.body.error.code).toBe('VALIDATION_ERROR');
  });
});
