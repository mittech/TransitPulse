import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { Redis } from 'ioredis';
import {
  AlertSeveritySchema,
  AlertStatusSchema,
  AlertTypeSchema,
  SOCKET_EVENTS,
  safePlainText,
} from '@transitpulse/shared';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { NotFoundError } from '../../common/errors.js';
import type { AuditService } from '../audit/audit.service.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import type { RedisKeys } from '../../infrastructure/redis.js';

const AlertsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  type: AlertTypeSchema.optional(),
  severity: AlertSeveritySchema.optional(),
  status: AlertStatusSchema.optional(),
  busId: z.string().uuid().optional(),
  routeId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const ResolveBodySchema = z
  .object({
    resolutionNote: safePlainText(0, 500).optional(),
  })
  .strict();

const IdParamSchema = z.object({ id: z.string().uuid() });

export function createAlertsRouter(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
  auditService: AuditService,
  realtime: RealtimePublisher,
): Router {
  const router = Router();

  router.get('/', validate({ query: AlertsQuerySchema }), async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof AlertsQuerySchema>;
      const where: Prisma.AlertWhereInput = {
        ...(q.type ? { type: q.type } : {}),
        ...(q.severity ? { severity: q.severity } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.busId ? { busId: q.busId } : {}),
        ...(q.routeId ? { routeId: q.routeId } : {}),
        ...(q.from || q.to
          ? {
              createdAt: {
                ...(q.from ? { gte: new Date(q.from) } : {}),
                ...(q.to ? { lte: new Date(q.to) } : {}),
              },
            }
          : {}),
      };

      const [items, total, statusGroups, severityGroups] = await Promise.all([
        prisma.alert.findMany({
          where,
          orderBy: [{ status: 'asc' }, { lastSeenAt: 'desc' }],
          skip: (q.page - 1) * q.limit,
          take: q.limit,
          include: {
            bus: { select: { id: true, fleetNumber: true } },
            route: { select: { id: true, code: true, name: true } },
            ackUser: { select: { id: true, fullName: true, email: true } },
          },
        }),
        prisma.alert.count({ where }),
        prisma.alert.groupBy({
          by: ['status'],
          _count: { _all: true },
        }),
        prisma.alert.groupBy({
          by: ['severity'],
          where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
          _count: { _all: true },
        }),
      ]);

      const summary = {
        open: 0,
        acknowledged: 0,
        resolved: 0,
        activeCritical: 0,
        activeWarning: 0,
      };
      for (const s of statusGroups) {
        if (s.status === 'OPEN') summary.open = s._count._all;
        if (s.status === 'ACKNOWLEDGED') summary.acknowledged = s._count._all;
        if (s.status === 'RESOLVED') summary.resolved = s._count._all;
      }
      for (const sev of severityGroups) {
        if (sev.severity === 'CRITICAL') summary.activeCritical = sev._count._all;
        if (sev.severity === 'WARNING') summary.activeWarning = sev._count._all;
      }

      res.json({
        data: items,
        pagination: {
          page: q.page,
          limit: q.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / q.limit)),
        },
        meta: { requestId: req.requestId, simulated: true, summary },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:id/acknowledge',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ params: IdParamSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.alert.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('Alert not found');

        const updated = await prisma.alert.update({
          where: { id: req.params.id },
          data: {
            status: 'ACKNOWLEDGED',
            acknowledgedBy: req.user!.userId,
            acknowledgedAt: new Date(),
          },
          include: {
            bus: { select: { id: true, fleetNumber: true } },
            route: { select: { id: true, code: true, name: true } },
          },
        });

        realtime.emitAll(SOCKET_EVENTS.ALERT_UPDATED, {
          id: updated.id,
          status: updated.status,
          occurrenceCount: updated.occurrenceCount,
          lastSeenAt: updated.lastSeenAt.toISOString(),
          acknowledgedBy: updated.acknowledgedBy,
          acknowledgedAt: updated.acknowledgedAt?.toISOString() ?? null,
          resolvedAt: updated.resolvedAt?.toISOString() ?? null,
        });

        await auditService.recordFromRequest(req, 'ALERT_ACKNOWLEDGED', 'alert', updated.id);
        res.json({ data: updated, meta: { requestId: req.requestId } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id/resolve',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ params: IdParamSchema, body: ResolveBodySchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.alert.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('Alert not found');

        const updated = await prisma.alert.update({
          where: { id: req.params.id },
          data: {
            status: 'RESOLVED',
            autoResolved: false,
            acknowledgedBy: existing.acknowledgedBy ?? req.user!.userId,
            acknowledgedAt: existing.acknowledgedAt ?? new Date(),
            resolvedAt: new Date(),
            resolutionNote: req.body?.resolutionNote?.trim() || null,
          },
          include: {
            bus: { select: { id: true, fleetNumber: true } },
            route: { select: { id: true, code: true, name: true } },
          },
        });

        await redis.del(keys.alertActive(existing.busId, existing.type));

        realtime.emitAll(SOCKET_EVENTS.ALERT_UPDATED, {
          id: updated.id,
          status: updated.status,
          autoResolved: false,
          occurrenceCount: updated.occurrenceCount,
          lastSeenAt: updated.lastSeenAt.toISOString(),
          acknowledgedBy: updated.acknowledgedBy,
          acknowledgedAt: updated.acknowledgedAt?.toISOString() ?? null,
          resolvedAt: updated.resolvedAt?.toISOString() ?? null,
        });

        await auditService.recordFromRequest(req, 'ALERT_RESOLVED', 'alert', updated.id, {
          resolutionNote: updated.resolutionNote,
        });
        res.json({ data: updated, meta: { requestId: req.requestId } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
