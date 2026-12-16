import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { createApp, type AppContext } from '../../src/app.js';
import { createNoopRealtimePublisher, type RealtimePublisher } from '../../src/infrastructure/realtime.js';
import { runSeed } from '../../prisma/seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../../..');
dotenv.config({ path: path.join(rootDir, '.env') });

export interface TestEnv {
  prisma: PrismaClient;
  redis: Redis;
  ctx: AppContext;
  devices: Array<{
    deviceUid: string;
    apiKey: string;
    busId: string;
    fleetNumber: string;
    routeCode: string;
  }>;
  cleanup: () => Promise<void>;
}

export async function setupTestEnv(realtimeOverride?: RealtimePublisher): Promise<TestEnv> {
  const testDbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL!;
  const testRedisUrl = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379/1';

  const prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
  const redis = new Redis(testRedisUrl);

  await prisma.$connect();
  await redis.flushdb();

  // Clean tables in dependency order
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      audit_logs, alerts, telemetry_points, trips,
      gps_devices, buses, stops, routes, refresh_tokens, users
    RESTART IDENTITY CASCADE
  `);

  // Seed synthetic test domain
  await runSeed(prisma);

  const keysJson = JSON.parse(
    await fs.readFile(path.join(rootDir, '.simulator-keys.json'), 'utf8'),
  ) as { devices: TestEnv['devices'] };

  const ctx = createApp({
    prisma,
    redis,
    realtime: realtimeOverride ?? createNoopRealtimePublisher(),
    redisPrefix: 'tp_test:',
    disableRateLimit: true,
  });

  return {
    prisma,
    redis,
    ctx,
    devices: keysJson.devices,
    async cleanup() {
      ctx.offlineSweeper.stop();
      ctx.telemetryRetentionJob.stop();
      await redis.flushdb();
      await redis.quit();
      await prisma.$disconnect();
    },
  };
}

export async function loginAs(
  app: import('express').Express,
  email: string,
  password: string,
): Promise<{ accessToken: string; refreshToken: string; cookies: string[] }> {
  const { default: request } = await import('supertest');
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);
  const rawSetCookie = res.headers['set-cookie'];
  const cookies = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : [];
  const refreshCookie = cookies.find((c) => c.startsWith('tp_refresh_token='));
  const refreshToken = refreshCookie?.split(';')[0]?.split('=').slice(1).join('=') ?? '';
  return {
    accessToken: res.body.data.accessToken as string,
    refreshToken,
    cookies,
  };
}
