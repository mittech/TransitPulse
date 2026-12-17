import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { io as ioClient } from 'socket.io-client';
import {
  AHMEDABAD_SYNTHETIC_ROUTES,
  SOCKET_EVENTS,
  SOCKET_NAMESPACE,
  type LiveBusState,
} from '@transitpulse/shared';
import { createApp } from '../src/app.js';
import { createRealtimeHub } from '../src/infrastructure/realtime.js';
import { createRedisKeys } from '../src/infrastructure/redis.js';
import { getEnv } from '../src/config/env.js';
import { hashDeviceApiKey } from '../src/common/crypto.js';
import { runSeed, type SeededDeviceCredential } from '../prisma/seed.js';
import {
  assertSafeTestDatabaseConnection,
  resolveSafeTestDatabaseUrl,
  resolveSafeTestRedisUrl,
} from '../tests/helpers/test-db-guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../..', '.env') });

interface StageResult {
  vehicles: number;
  ticksPerVehicle: number;
  totalRequests: number;
  durationSeconds: number;
  rps: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  p99LatencyMs: number;
  errorRatePct: number;
  wsSampleCount: number;
  wsAvgLatencyMs: number;
  wsP95LatencyMs: number;
  redisUsedMemoryHuman: string;
  redisUsedMemoryDeltaBytes: number;
  postgresQueryMs: number;
  cpuMs: number;
  heapUsedMb: number;
  outboxPending: number;
  outboxFailed: number;
  onlineSetCount: number;
  h3SumCount: number;
  consistencyExact: boolean;
}

function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function provisionAdditionalTestFleet(
  prisma: PrismaClient,
  baseDevices: SeededDeviceCredential[],
  targetCount: number,
  pepper: string,
): Promise<SeededDeviceCredential[]> {
  if (targetCount <= baseDevices.length) {
    return baseDevices.slice(0, targetCount);
  }

  const routes = await prisma.route.findMany({ select: { id: true, code: true } });
  const extraCount = targetCount - baseDevices.length;
  const extras: SeededDeviceCredential[] = [];

  for (let i = 0; i < extraCount; i++) {
    const idx = baseDevices.length + i + 1;
    const suffix = String(idx).padStart(4, '0');
    const route = routes[i % routes.length];
    const fleetNumber = `LOAD-BUS-${suffix}`;
    const plate = `GJ01LD${suffix}`;
    const deviceUid = `LOAD-DEV-${suffix}`;
    const rawKey = `tp_load_${suffix}_${crypto.randomBytes(8).toString('hex')}`;
    const apiKeyHash = hashDeviceApiKey(rawKey, pepper);

    const bus = await prisma.bus.create({
      data: {
        fleetNumber,
        registrationPlate: plate,
        model: 'Load Benchmark Bus',
        capacity: 45,
        assignedRouteId: route.id,
        operationalStatus: 'ACTIVE',
        connectivityStatus: 'OFFLINE',
        isSimulated: true,
      },
    });

    await prisma.gpsDevice.create({
      data: {
        deviceUid,
        apiKeyHash,
        apiKeyPrefix: rawKey.slice(0, 12),
        busId: bus.id,
        status: 'ACTIVE',
        firmwareVersion: 'bench-1.0.0',
        isSimulated: true,
      },
    });

    await prisma.trip.create({
      data: {
        busId: bus.id,
        routeId: route.id,
        status: 'IN_PROGRESS',
      },
    });

    extras.push({
      deviceUid,
      deviceId: deviceUid,
      apiKey: rawKey,
      busId: bus.id,
      fleetNumber,
      routeCode: route.code,
    });
  }

  return [...baseDevices, ...extras];
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      await worker(items[idx]);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const tierArg = parseArg('vehicles', '20,100,500,1000');
  const tiers = tierArg
    .split(',')
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const ticksPerVehicle = Number(parseArg('ticks', '3'));
  const concurrency = Number(parseArg('concurrency', '64'));

  const env = getEnv();
  const testDbUrl = resolveSafeTestDatabaseUrl();
  const testRedisUrl = resolveSafeTestRedisUrl();
  const prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
  const redis = new Redis(testRedisUrl);

  await prisma.$connect();
  await assertSafeTestDatabaseConnection(prisma, testDbUrl);
  await redis.flushdb();
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE audit_logs, alerts, telemetry_outbox, telemetry_points, trips, gps_devices, buses, stops, routes, refresh_tokens, users RESTART IDENTITY CASCADE',
  );

  const seeded = await runSeed(prisma, { writeSimulatorKeysFile: false });
  const maxTier = Math.max(...tiers);
  const allDevices = await provisionAdditionalTestFleet(
    prisma,
    seeded.devices,
    maxTier,
    env.DEVICE_KEY_PEPPER,
  );

  const redisPrefix = 'tp_load:';
  const keys = createRedisKeys(redisPrefix);
  const server = http.createServer();
  const realtime = createRealtimeHub(server, { prisma, redis, keys });
  const ctx = createApp({
    prisma,
    redis,
    realtime,
    redisPrefix,
    disableRateLimit: true,
  });
  server.on('request', ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Admin Socket.IO observer for end-to-end WebSocket broadcast latency measurement
  const adminUser = await prisma.user.findFirstOrThrow({
    where: { role: 'ADMIN', isActive: true },
  });
  const adminToken = jwt.sign(
    {
      sub: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      jti: crypto.randomUUID(),
    },
    env.JWT_ACCESS_SECRET,
    { algorithm: 'HS256', expiresIn: '10m' },
  );
  const wsClient = ioClient(`${baseUrl}${SOCKET_NAMESPACE}`, {
    auth: { token: adminToken },
    transports: ['websocket'],
  });
  await new Promise<void>((resolve, reject) => {
    wsClient.once('connect', resolve);
    wsClient.once('connect_error', reject);
  });

  const results: StageResult[] = [];
  const sentTimestampMap = new Map<string, number>();
  let wsLatencies: number[] = [];

  wsClient.on(SOCKET_EVENTS.BUS_TELEMETRY, (ev: LiveBusState) => {
    const key = `${ev.busId}:${ev.seq}`;
    const started = sentTimestampMap.get(key);
    if (started !== undefined) {
      wsLatencies.push(performance.now() - started);
      sentTimestampMap.delete(key);
    }
  });

  try {
    for (const tier of tiers) {
      await redis.flushdb();
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE alerts, telemetry_outbox, telemetry_points RESTART IDENTITY CASCADE',
      );
      sentTimestampMap.clear();
      wsLatencies = [];

      const fleet = allDevices.slice(0, tier);
      const latenciesMs: number[] = [];
      let errors = 0;

      const redisInfoBefore = await redis.info('memory');
      const memMatchBefore = /used_memory:(\d+)/.exec(redisInfoBefore);
      const memBeforeBytes = memMatchBefore ? Number(memMatchBefore[1]) : 0;

      const cpuStart = process.cpuUsage();
      const tStart = performance.now();

      for (let tick = 1; tick <= ticksPerVehicle; tick++) {
        const tickStartMs = Date.now();
        await runWithConcurrency(fleet, concurrency, async (dev) => {
          const idx = fleet.indexOf(dev);
          const route = AHMEDABAD_SYNTHETIC_ROUTES[idx % AHMEDABAD_SYNTHETIC_ROUTES.length];
          const wp = route.waypoints[tick % route.waypoints.length];
          const seq = tick;
          const sendPerf = performance.now();
          sentTimestampMap.set(`${dev.busId}:${seq}`, sendPerf);

          try {
            const res = await fetch(`${baseUrl}/api/v1/telemetry/ingest`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Device-Id': dev.deviceUid,
                'X-Device-Key': dev.apiKey,
              },
              body: JSON.stringify({
                recordedAt: new Date(tickStartMs + idx * 2).toISOString(),
                seq,
                latitude: Number((wp[0] + (idx % 5) * 0.0004).toFixed(6)),
                longitude: Number((wp[1] + (idx % 7) * 0.0004).toFixed(6)),
                speedKmh: 35,
                heading: 90,
              }),
            });
            latenciesMs.push(performance.now() - sendPerf);
            if (!res.ok) errors += 1;
          } catch {
            latenciesMs.push(performance.now() - sendPerf);
            errors += 1;
          }
        });
      }

      const elapsedSeconds = (performance.now() - tStart) / 1000;
      const cpuUsed = process.cpuUsage(cpuStart);
      const cpuMs = Math.round((cpuUsed.user + cpuUsed.system) / 1000);

      // Give Socket.IO a brief flush beat for in-flight deliveries
      await new Promise((r) => setTimeout(r, 150));

      const pgStart = performance.now();
      await prisma.telemetryPoint.count();
      const postgresQueryMs = Number((performance.now() - pgStart).toFixed(2));

      const redisInfoAfter = await redis.info('memory');
      const memMatchAfter = /used_memory:(\d+)/.exec(redisInfoAfter);
      const memAfterBytes = memMatchAfter ? Number(memMatchAfter[1]) : 0;
      const humanMatch = /used_memory_human:([^\r\n]+)/.exec(redisInfoAfter);

      const outbox = await ctx.trackingService.getOutboxStats();
      const onlineSetCount = await redis.scard(ctx.keys.busesOnline());
      const heatmap = await ctx.heatmapService.getLiveHeatmap();
      const h3SumCount = heatmap.cells.reduce((s, c) => s + c.busCount, 0);

      latenciesMs.sort((a, b) => a - b);
      wsLatencies.sort((a, b) => a - b);
      const totalReq = fleet.length * ticksPerVehicle;

      const stage: StageResult = {
        vehicles: tier,
        ticksPerVehicle,
        totalRequests: totalReq,
        durationSeconds: Number(elapsedSeconds.toFixed(2)),
        rps: Number((totalReq / elapsedSeconds).toFixed(1)),
        avgLatencyMs: Number(
          (latenciesMs.reduce((s, x) => s + x, 0) / latenciesMs.length).toFixed(2),
        ),
        p95LatencyMs: percentile(latenciesMs, 95),
        p99LatencyMs: percentile(latenciesMs, 99),
        errorRatePct: Number(((errors / totalReq) * 100).toFixed(2)),
        wsSampleCount: wsLatencies.length,
        wsAvgLatencyMs:
          wsLatencies.length > 0
            ? Number((wsLatencies.reduce((s, x) => s + x, 0) / wsLatencies.length).toFixed(2))
            : 0,
        wsP95LatencyMs: percentile(wsLatencies, 95),
        redisUsedMemoryHuman: humanMatch ? humanMatch[1].trim() : 'unknown',
        redisUsedMemoryDeltaBytes: memAfterBytes - memBeforeBytes,
        postgresQueryMs,
        cpuMs,
        heapUsedMb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1)),
        outboxPending: outbox.pending + outbox.processing,
        outboxFailed: outbox.failed,
        onlineSetCount,
        h3SumCount,
        consistencyExact: onlineSetCount === tier && h3SumCount === tier,
      };
      results.push(stage);
      console.log(
        `[LoadTest] vehicles=${stage.vehicles} reqs=${stage.totalRequests} rps=${stage.rps} avg=${stage.avgLatencyMs}ms p95=${stage.p95LatencyMs}ms err=${stage.errorRatePct}% wsAvg=${stage.wsAvgLatencyMs}ms redisMem=${stage.redisUsedMemoryHuman} exactH3=${stage.consistencyExact} (${h3SumCount}/${onlineSetCount})`,
      );
    }

    console.log('\nLOAD_TEST_JSON_START');
    console.log(JSON.stringify(results, null, 2));
    console.log('LOAD_TEST_JSON_END');
  } finally {
    wsClient.close();
    ctx.offlineSweeper.stop();
    ctx.telemetryRetentionJob.stop();
    ctx.outboxWorker.stop();
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await redis.flushdb();
    await redis.quit();
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE audit_logs, alerts, telemetry_outbox, telemetry_points, trips, gps_devices, buses, stops, routes, refresh_tokens, users RESTART IDENTITY CASCADE',
    );
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Load test fatal error:', err);
  process.exit(1);
});
