import crypto from 'node:crypto';
import http from 'node:http';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SOCKET_EVENTS, SOCKET_NAMESPACE } from '@transitpulse/shared';
import { createApp, type AppContext } from '../src/app.js';
import { createRealtimeHub } from '../src/infrastructure/realtime.js';
import { createRedisKeys } from '../src/infrastructure/redis.js';
import { getEnv } from '../src/config/env.js';
import { runSeed, type SeededDeviceCredential } from '../prisma/seed.js';
import { loginAs } from './helpers/test-harness.js';
import {
  assertSafeTestDatabaseConnection,
  resolveSafeTestDatabaseUrl,
  resolveSafeTestRedisUrl,
} from './helpers/test-db-guard.js';

describe('Socket.IO Real-Time Hub Auth, Expiry, Revocation & Room RBAC', () => {
  let prisma: PrismaClient | undefined;
  let redis: Redis | undefined;
  let ctx: AppContext | undefined;
  let devices: SeededDeviceCredential[] = [];
  let server: http.Server | undefined;
  let realtime: ReturnType<typeof createRealtimeHub> | undefined;
  let baseUrl = '';
  let cleanedUp = false;

  const teardown = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    ctx?.offlineSweeper.stop();
    ctx?.telemetryRetentionJob.stop();
    ctx?.outboxWorker.stop();
    if (realtime) {
      await realtime.close().catch(() => {});
    }
    if (server?.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (redis) {
      await redis.flushdb().catch(() => {});
      await redis.quit().catch(() => {});
    }
    if (prisma) {
      await prisma.$disconnect().catch(() => {});
    }
  };

  beforeAll(async () => {
    const testDbUrl = resolveSafeTestDatabaseUrl();
    const testRedisUrl = resolveSafeTestRedisUrl();
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    redis = new Redis(testRedisUrl);

    try {
      await prisma.$connect();
      await assertSafeTestDatabaseConnection(prisma, testDbUrl);
      await redis.flushdb();
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE audit_logs, alerts, telemetry_outbox, telemetry_points, trips, gps_devices, buses, stops, routes, refresh_tokens, users RESTART IDENTITY CASCADE',
      );
      const seeded = await runSeed(prisma, { writeSimulatorKeysFile: false });
      devices = seeded.devices;

      const keys = createRedisKeys('tp_test:');
      server = http.createServer();
      realtime = createRealtimeHub(server, {
        prisma,
        redis,
        keys,
        sweepIntervalMs: 250,
      });
      ctx = createApp({
        prisma,
        redis,
        realtime,
        redisPrefix: 'tp_test:',
        disableRateLimit: true,
      });
      server.on('request', ctx.app);

      await new Promise<void>((resolve) => {
        server!.listen(0, '127.0.0.1', () => {
          const addr = server!.address() as { port: number };
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    } catch (err) {
      await teardown();
      throw err;
    }
  });

  afterAll(async () => {
    await teardown();
  });

  it('rejects missing, invalid, and expired tokens on handshake', async () => {
    const appEnv = getEnv();
    const expiredToken = jwt.sign(
      {
        sub: '00000000-0000-0000-0000-000000000001',
        email: 'viewer@transitpulse.local',
        role: 'VIEWER',
        jti: crypto.randomUUID(),
      },
      appEnv.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '-10s' },
    );

    for (const token of [undefined, 'not-a-jwt', expiredToken]) {
      await new Promise<void>((resolve, reject) => {
        const badSocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
          auth: token ? { token } : undefined,
          transports: ['websocket'],
          reconnection: false,
        });
        badSocket.on('connect_error', () => {
          badSocket.close();
          resolve();
        });
        badSocket.on('connect', () => {
          badSocket.close();
          reject(new Error(`Socket unexpectedly connected with token=${String(token)}`));
        });
      });
    }
  });

  it('delivers telemetry to authenticated sockets and enforces room validation & RBAC', async () => {
    const { accessToken } = await loginAs(
      ctx.app,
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

    const badRouteAck = await new Promise<boolean>((resolve) => {
      client.emit('subscribe:route', 'not-a-uuid', (ok: boolean) => resolve(ok));
    });
    expect(badRouteAck).toBe(false);

    const adminAck = await new Promise<boolean>((resolve) => {
      client.emit('subscribe:admin', {}, (ok: boolean) => resolve(ok));
    });
    expect(adminAck).toBe(false);

    const receivedTelemetry = new Promise<{ busId: string; speedKmh: number }>((resolve) => {
      client.on(SOCKET_EVENTS.BUS_TELEMETRY, (data) => resolve(data));
    });

    const dev = devices[0];
    await request(ctx.app)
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

  it('disconnects active socket upon JWT expiry and allows live auth:refresh extension', async () => {
    const viewer = await prisma.user.findUniqueOrThrow({
      where: { email: 'viewer@transitpulse.local' },
    });
    const appEnv = getEnv();

    const shortToken = jwt.sign(
      { sub: viewer.id, email: viewer.email, role: viewer.role, jti: crypto.randomUUID() },
      appEnv.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1s' },
    );

    const expiringSocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
      auth: { token: shortToken },
      transports: ['websocket'],
      reconnection: false,
    });

    const expiredNotice = new Promise<{ code: string }>((resolve) => {
      expiringSocket.on('auth:expired', (payload) => resolve(payload));
    });
    const disconnected = new Promise<void>((resolve) => {
      expiringSocket.on('disconnect', () => resolve());
    });

    const notice = await expiredNotice;
    expect(notice.code).toBe('TOKEN_EXPIRED');
    await disconnected;
    expiringSocket.close();

    const shortRefreshStart = jwt.sign(
      { sub: viewer.id, email: viewer.email, role: viewer.role, jti: crypto.randomUUID() },
      appEnv.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1s' },
    );
    const extendedToken = jwt.sign(
      { sub: viewer.id, email: viewer.email, role: viewer.role, jti: crypto.randomUUID() },
      appEnv.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '2m' },
    );

    const refreshSocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
      auth: { token: shortRefreshStart },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((resolve) => refreshSocket.on('connect', () => resolve()));

    const ack = await new Promise<{ ok: boolean }>((resolve) => {
      refreshSocket.emit('auth:refresh', { token: extendedToken }, (res: { ok: boolean }) =>
        resolve(res),
      );
    });
    expect(ack.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 1250));
    expect(refreshSocket.connected).toBe(true);
    refreshSocket.close();
  });

  it('disconnects socket and rejects token on logout revocation or user deactivation', async () => {
    const loginRes = await loginAs(ctx.app, 'operator@transitpulse.local', 'Operator@Transit2026!');

    const socket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
      auth: { token: loginRes.accessToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((resolve) => socket.on('connect', () => resolve()));

    const disconnected = new Promise<void>((resolve) => {
      socket.on('disconnect', () => resolve());
    });

    await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${loginRes.accessToken}`)
      .set('Cookie', loginRes.cookies)
      .send({})
      .expect(200);

    await disconnected;
    socket.close();

    await new Promise<void>((resolve, reject) => {
      const retrySocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
        auth: { token: loginRes.accessToken },
        transports: ['websocket'],
        reconnection: false,
      });
      retrySocket.on('connect_error', () => {
        retrySocket.close();
        resolve();
      });
      retrySocket.on('connect', () => {
        retrySocket.close();
        reject(new Error('Revoked token should not reconnect'));
      });
    });

    const adminLogin = await loginAs(ctx.app, 'admin@transitpulse.local', 'Admin@Transit2026!');
    const opLogin2 = await loginAs(ctx.app, 'operator@transitpulse.local', 'Operator@Transit2026!');
    const opUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'operator@transitpulse.local' },
    });

    const opSocket = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
      auth: { token: opLogin2.accessToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((resolve) => opSocket.on('connect', () => resolve()));
    const opDisconnected = new Promise<void>((resolve) =>
      opSocket.on('disconnect', () => resolve()),
    );

    await request(ctx.app)
      .patch(`/api/v1/users/${opUser.id}`)
      .set('Authorization', `Bearer ${adminLogin.accessToken}`)
      .send({ isActive: false })
      .expect(200);

    await opDisconnected;
    opSocket.close();
  });
});
