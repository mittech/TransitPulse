import http from 'node:http';
import { io as ioClient } from 'socket.io-client';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SOCKET_EVENTS, SOCKET_NAMESPACE } from '@transitpulse/shared';
import { createRealtimeHub } from '../src/infrastructure/realtime.js';
import { loginAs, setupTestEnv, type TestEnv } from './helpers/test-harness.js';

describe('Socket.IO Real-Time Hub Auth & Fanout', () => {
  let env: TestEnv;
  let server: http.Server;
  let realtime: ReturnType<typeof createRealtimeHub>;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer();
    realtime = createRealtimeHub(server);
    env = await setupTestEnv(realtime);
    server.on('request', env.ctx.app);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await env.cleanup();
  });

  it('rejects unauthenticated sockets and delivers bus:telemetry to authenticated sockets', async () => {
    // 1. Unauthenticated socket rejected
    await new Promise<void>((resolve, reject) => {
      const badSocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
        transports: ['websocket'],
        reconnection: false,
      });
      badSocket.on('connect_error', () => {
        badSocket.close();
        resolve();
      });
      badSocket.on('connect', () => {
        badSocket.close();
        reject(new Error('Unauthenticated socket should not connect'));
      });
    });

    // 2. Authenticated socket receives telemetry & heatmap updates
    const { accessToken } = await loginAs(
      env.ctx.app,
      'viewer@transitpulse.local',
      'Viewer@Transit2026!',
    );

    const client = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
      auth: { token: accessToken },
      transports: ['websocket'],
      reconnection: false,
    });

    await new Promise<void>((resolve, reject) => {
      client.on('connect', () => resolve());
      client.on('connect_error', (e) => reject(e));
    });

    const receivedTelemetry = new Promise<{ busId: string; speedKmh: number }>((resolve) => {
      client.on(SOCKET_EVENTS.BUS_TELEMETRY, (data) => resolve(data));
    });

    const dev = env.devices[0];
    await request(env.ctx.app)
      .post('/api/v1/telemetry/ingest')
      .set('X-Device-Id', dev.deviceUid)
      .set('X-Device-Key', dev.apiKey)
      .send({
        recordedAt: new Date().toISOString(),
        seq: 1,
        latitude: 23.0278,
        longitude: 72.5068,
        speedKmh: 38.5,
        heading: 120,
      })
      .expect(200);

    const evt = await receivedTelemetry;
    expect(evt.busId).toBe(dev.busId);
    expect(evt.speedKmh).toBe(38.5);
    client.close();
  });
});
