import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { ConnectivityStatusSchema, TelemetryIngestSchema } from '@transitpulse/shared';
import { validate } from '../../common/middleware/validate.js';
import { NotFoundError } from '../../common/errors.js';
import type { TrackingService } from './tracking.service.js';

const LiveQuerySchema = z.object({
  routeId: z.string().uuid().optional(),
  status: ConnectivityStatusSchema.optional(),
});

const BusIdParamSchema = z.object({ busId: z.string().uuid() });

export function createIngestionRouter(
  trackingService: TrackingService,
  deviceAuthMiddleware: import('express').RequestHandler,
  ingestLimiter: import('express').RequestHandler,
  ingestDeviceLimiter: import('express').RequestHandler,
): Router {
  const router = Router();

  router.post(
    '/ingest',
    ingestLimiter,
    deviceAuthMiddleware,
    ingestDeviceLimiter,
    validate({ body: TelemetryIngestSchema }),
    async (req, res, next) => {
      try {
        const result = await trackingService.ingest(req.device!, req.body);
        const httpStatus =
          result.status === 'out_of_order_archived' ||
          result.status === 'persisted_pending_recovery'
            ? 202
            : 200;
        res.status(httpStatus).json({
          data: result,
          meta: { requestId: req.requestId, simulated: req.device!.isSimulated },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/outbox/stats', async (req, res, next) => {
    try {
      const stats = await trackingService.getOutboxStats();
      res.json({
        data: stats,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

const AnalyticsQuerySchema = z.object({
  minutes: z.coerce.number().int().min(15).max(360).default(60),
});

export function createTrackingRouter(
  trackingService: TrackingService,
  prisma: PrismaClient,
): Router {
  const router = Router();

  router.get('/overview', async (req, res, next) => {
    try {
      const overview = await trackingService.getOverviewSummary();
      res.json({
        data: overview,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics', validate({ query: AnalyticsQuerySchema }), async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof AnalyticsQuerySchema>;
      const analytics = await trackingService.getAnalyticsSeries(q.minutes);
      res.json({
        data: analytics,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/live', validate({ query: LiveQuerySchema }), async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof LiveQuerySchema>;
      const buses = await trackingService.getLiveSnapshot(q);
      res.json({
        data: buses,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/buses/:busId', validate({ params: BusIdParamSchema }), async (req, res, next) => {
    try {
      const bus = await prisma.bus.findUnique({
        where: { id: req.params.busId },
        include: {
          assignedRoute: {
            select: { id: true, code: true, name: true, colorHex: true, maxSpeedKmh: true },
          },
          device: { select: { id: true, deviceUid: true, status: true, lastHeartbeatAt: true } },
          trips: {
            orderBy: { startedAt: 'desc' },
            take: 1,
          },
          alerts: {
            orderBy: { createdAt: 'desc' },
            take: 10,
          },
          telemetryPoints: {
            orderBy: { recordedAt: 'desc' },
            take: 25,
            select: {
              id: true,
              seq: true,
              recordedAt: true,
              latitude: true,
              longitude: true,
              speedKmh: true,
              heading: true,
              h3Res8: true,
              isOutOfOrder: true,
            },
          },
        },
      });

      if (!bus) throw new NotFoundError('Bus not found');

      res.json({
        data: {
          ...bus,
          telemetryPoints: bus.telemetryPoints.map((p) => ({
            ...p,
            id: p.id.toString(),
            seq: Number(p.seq),
          })),
        },
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/outbox/stats', async (req, res, next) => {
    try {
      const stats = await trackingService.getOutboxStats();
      res.json({
        data: stats,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
