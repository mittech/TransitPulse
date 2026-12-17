import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { createApp, type AppContext } from '../../src/app.js';
import {
  createNoopRealtimePublisher,
  type RealtimePublisher,
} from '../../src/infrastructure/realtime.js';
import { runSeed, type SeededDeviceCredential } from '../../prisma/seed.js';
import {
  assertSafeTestDatabaseConnection,
  resolveSafeTestDatabaseUrl,
  resolveSafeTestRedisUrl,
} from './test-db-guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../../..');
dotenv.config({ path: path.join(rootDir, '.env') });

export interface TestEnv {
  prisma: PrismaClient;
  redis: Redis;
  ctx: AppContext;
  devices: SeededDeviceCredential[];
  cleanup: () => Promise<void>;
}

export async function setupTestEnv(realtimeOverride?: RealtimePublisher): Promise<TestEnv> {
  const testDbUrl = resolveSafeTestDatabaseUrl();
  const testRedisUrl = resolveSafeTestRedisUrl();

  const prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
  const redis = new Redis(testRedisUrl);

  await prisma.$connect();
  await assertSafeTestDatabaseConnection(prisma, testDbUrl);
  await redis.flushdb();

  // Clean tables in dependency order strictly on verified *_test database
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      audit_logs, alerts, telemetry_outbox, telemetry_points, trips,
      gps_devices, buses, stops, routes, refresh_tokens, users
    RESTART IDENTITY CASCADE
  `);

  // Seed synthetic test domain without overwriting dev .simulator-keys.json
  const { devices } = await runSeed(prisma, { writeSimulatorKeysFile: false });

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
    devices,
    async cleanup() {
      ctx.offlineSweeper.stop();
      ctx.telemetryRetentionJob.stop();
      ctx.outboxWorker.stop();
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
  const res = await request(app).post('/api/v1/auth/login').send({ email, password }).expect(200);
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
