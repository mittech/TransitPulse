import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import swaggerUi from 'swagger-ui-express';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { getEnv } from './config/env.js';
import { openApiSpec } from './config/swagger.js';
import { requestIdMiddleware } from './common/middleware/request-id.js';
import { errorHandler } from './common/middleware/error-handler.js';
import {
  createAuthenticateUserMiddleware,
  createDeviceAuthMiddleware,
} from './common/middleware/auth.js';
import { createRateLimiters } from './common/middleware/rate-limit.js';
import { createLuaScriptRunner, createRedisKeys, type RedisKeys } from './infrastructure/redis.js';
import type { RealtimePublisher } from './infrastructure/realtime.js';
import { AuditService } from './modules/audit/audit.service.js';
import { createAuditRouter } from './modules/audit/audit.router.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createAuthRouter } from './modules/auth/auth.router.js';
import { createUsersRouter } from './modules/users/users.router.js';
import { createFleetRouter } from './modules/fleet/fleet.router.js';
import { createDevicesRouter } from './modules/devices/devices.router.js';
import { createRoutesRouter } from './modules/routes/routes.router.js';
import { createTripsRouter } from './modules/trips/trips.router.js';
import { createAlertsRouter } from './modules/alerts/alerts.router.js';
import { AlertEngineService } from './modules/alerts/alert-engine.service.js';
import { HeatmapService } from './modules/heatmap/heatmap.service.js';
import { createHeatmapRouter } from './modules/heatmap/heatmap.router.js';
import { TrackingService } from './modules/tracking/tracking.service.js';
import { createIngestionRouter, createTrackingRouter } from './modules/tracking/tracking.router.js';
import { OfflineSweeper } from './modules/tracking/offline-sweeper.js';
import { TelemetryRetentionJob } from './modules/tracking/retention.js';
import { TelemetryOutboxWorker } from './modules/tracking/outbox-worker.js';

export interface AppContext {
  app: express.Express;
  keys: RedisKeys;
  heatmapService: HeatmapService;
  trackingService: TrackingService;
  alertEngine: AlertEngineService;
  offlineSweeper: OfflineSweeper;
  telemetryRetentionJob: TelemetryRetentionJob;
  outboxWorker: TelemetryOutboxWorker;
}

export function createApp(deps: {
  prisma: PrismaClient;
  redis: Redis;
  realtime: RealtimePublisher;
  redisPrefix?: string;
  disableRateLimit?: boolean;
}): AppContext {
  const env = getEnv();
  const app = express();
  const keys = createRedisKeys(deps.redisPrefix ?? 'tp:');
  const lua = createLuaScriptRunner(deps.redis);

  app.disable('x-powered-by');
  const trustProxyRaw = env.TRUST_PROXY.trim().toLowerCase();
  if (trustProxyRaw === 'true') {
    app.set('trust proxy', true);
  } else if (/^\d+$/.test(trustProxyRaw)) {
    app.set('trust proxy', Number(trustProxyRaw));
  } else if (trustProxyRaw !== 'false' && trustProxyRaw !== '') {
    app.set('trust proxy', env.TRUST_PROXY);
  }
  app.use(requestIdMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: false, // Swagger UI & Leaflet tile compatibility in local SPA
    }),
  );
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Services
  const auditService = new AuditService(deps.prisma);
  const authService = new AuthService(deps.prisma, deps.redis, keys, auditService);
  const heatmapService = new HeatmapService(deps.redis, keys, lua);
  const alertEngine = new AlertEngineService(deps.prisma, deps.redis, keys, deps.realtime);
  const trackingService = new TrackingService(
    deps.prisma,
    deps.redis,
    keys,
    lua,
    heatmapService,
    alertEngine,
    deps.realtime,
  );
  const outboxWorker = new TelemetryOutboxWorker(trackingService);
  const offlineSweeper = new OfflineSweeper(
    deps.prisma,
    deps.redis,
    keys,
    lua,
    heatmapService,
    deps.realtime,
  );
  const telemetryRetentionJob = new TelemetryRetentionJob(deps.prisma);

  const noopLimiter: express.RequestHandler = (_req, _res, next) => next();
  const limiters = deps.disableRateLimit
    ? {
        authLoginLimiter: noopLimiter,
        authLoginIpLimiter: noopLimiter,
        authRefreshLimiter: noopLimiter,
        ingestLimiter: noopLimiter,
        ingestDeviceLimiter: noopLimiter,
        apiGeneralLimiter: noopLimiter,
      }
    : createRateLimiters(deps.redis, `${deps.redisPrefix ?? 'tp:'}rl:`);

  const authenticateUser = createAuthenticateUserMiddleware(deps.prisma, deps.redis, keys);

  // Swagger / OpenAPI docs
  app.get('/api/docs.json', (_req, res) => {
    res.json(openApiSpec);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // Public Health Checks
  app.get('/api/v1/health', (req, res) => {
    res.json({
      data: { status: 'ok', uptimeSeconds: Math.round(process.uptime()) },
      meta: { requestId: req.requestId, simulated: true },
    });
  });

  app.get('/api/v1/health/ready', async (req, res) => {
    try {
      const [pgCheck, redisPing] = await Promise.all([
        deps.prisma.$queryRaw<{ postgis_version: string }[]>(
          Prisma.sql`SELECT PostGIS_Version() AS postgis_version`,
        ),
        deps.redis.ping(),
      ]);
      res.json({
        data: {
          status: 'ready',
          postgres: 'ok',
          postgis: pgCheck[0]?.postgis_version ?? 'unknown',
          redis: redisPing === 'PONG' ? 'ok' : redisPing,
        },
        meta: { requestId: req.requestId },
      });
    } catch {
      res.status(503).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Database or Redis dependency not ready',
          requestId: req.requestId,
        },
      });
    }
  });

  // Public Auth & Device Telemetry Ingestion
  app.use(
    '/api/v1/auth',
    createAuthRouter(
      authService,
      limiters.authLoginLimiter,
      limiters.authRefreshLimiter,
      authenticateUser,
      limiters.authLoginIpLimiter,
      deps.realtime,
    ),
  );
  const deviceAuth = createDeviceAuthMiddleware(deps.prisma, deps.redis, keys);
  app.use(
    '/api/v1/telemetry',
    createIngestionRouter(
      trackingService,
      deviceAuth,
      limiters.ingestLimiter,
      limiters.ingestDeviceLimiter,
    ),
  );

  // Authenticated Human Operator / Admin / Viewer Endpoints
  const apiProtected = express.Router();
  apiProtected.use(authenticateUser);
  apiProtected.use(limiters.apiGeneralLimiter);
  apiProtected.use(
    '/users',
    createUsersRouter(deps.prisma, deps.redis, keys, auditService, deps.realtime),
  );
  apiProtected.use('/tracking', createTrackingRouter(trackingService, deps.prisma));
  apiProtected.use('/heatmap', createHeatmapRouter(heatmapService, auditService));
  apiProtected.use(
    '/buses',
    createFleetRouter(
      deps.prisma,
      deps.redis,
      keys,
      auditService,
      lua,
      heatmapService,
      deps.realtime,
    ),
  );
  apiProtected.use('/devices', createDevicesRouter(deps.prisma, deps.redis, keys, auditService));
  apiProtected.use('/routes', createRoutesRouter(deps.prisma, deps.redis, keys, auditService));
  apiProtected.use('/trips', createTripsRouter(deps.prisma, auditService));
  apiProtected.use(
    '/alerts',
    createAlertsRouter(deps.prisma, deps.redis, keys, auditService, deps.realtime),
  );
  apiProtected.use('/audit-logs', createAuditRouter(auditService));

  app.use('/api/v1', apiProtected);

  // 404 Handler
  app.use((req, res) => {
    res.status(404).json({
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `Endpoint ${req.method} ${req.originalUrl} not found`,
        requestId: req.requestId,
      },
    });
  });

  app.use(errorHandler);

  return {
    app,
    keys,
    heatmapService,
    trackingService,
    alertEngine,
    offlineSweeper,
    telemetryRetentionJob,
    outboxWorker,
  };
}
