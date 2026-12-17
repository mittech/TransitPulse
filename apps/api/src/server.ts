import http from 'node:http';
import { getEnv } from './config/env.js';
import { logger } from './config/logger.js';
import { createPrismaClient } from './infrastructure/prisma.js';
import { createRedisClient, createRedisKeys } from './infrastructure/redis.js';
import { createRealtimeHub } from './infrastructure/realtime.js';
import { createApp } from './app.js';

async function bootstrap() {
  const env = getEnv();
  const prisma = createPrismaClient(env.DATABASE_URL);
  const redis = createRedisClient(env.REDIS_URL);

  await prisma.$connect();
  await redis.ping();

  const server = http.createServer();
  const keys = createRedisKeys('tp:');
  const realtime = createRealtimeHub(server, { prisma, redis, keys });
  const { app, alertEngine, offlineSweeper, telemetryRetentionJob, outboxWorker } = createApp({
    prisma,
    redis,
    realtime,
  });

  await alertEngine.syncActiveMarkersFromDb();

  server.on('request', app);

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'TransitPulse API listening');
    offlineSweeper.start(env.OFFLINE_SWEEP_INTERVAL_MS, env.HEATMAP_RECONCILE_INTERVAL_MS);
    telemetryRetentionJob.start(env.TELEMETRY_RETENTION_DAYS, env.TELEMETRY_RETENTION_INTERVAL_MS);
    outboxWorker.start(env.OUTBOX_POLL_INTERVAL_MS);
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down TransitPulse API...');
    offlineSweeper.stop();
    telemetryRetentionJob.stop();
    outboxWorker.stop();
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Fatal startup failure');
  process.exit(1);
});
