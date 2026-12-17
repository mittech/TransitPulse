import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { Redis } from 'ioredis';
import {
  BusOperationalStatusSchema,
  ConnectivityStatusSchema,
  SOCKET_EVENTS,
  safePlainText,
  type HeatmapCell,
  type HeatmapDeltaEvent,
} from '@transitpulse/shared';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { NotFoundError } from '../../common/errors.js';
import type { LuaScriptRunner, RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import { HeatmapService, H3_PRIMARY_RESOLUTION } from '../heatmap/heatmap.service.js';
import type { AuditService } from '../audit/audit.service.js';

const FleetQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().max(64).optional(),
  routeId: z.string().uuid().optional(),
  operationalStatus: BusOperationalStatusSchema.optional(),
  connectivityStatus: ConnectivityStatusSchema.optional(),
});

const CreateBusSchema = z
  .object({
    fleetNumber: safePlainText(3, 32),
    registrationPlate: safePlainText(4, 32),
    model: safePlainText(2, 80),
    capacity: z.number().int().min(10).max(150).default(45),
    assignedRouteId: z.string().uuid().nullable().optional(),
    operationalStatus: BusOperationalStatusSchema.default('ACTIVE'),
  })
  .strict();

const UpdateBusSchema = CreateBusSchema.partial();
const IdParamSchema = z.object({ id: z.string().uuid() });

export function createFleetRouter(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
  auditService: AuditService,
  lua?: LuaScriptRunner,
  heatmapService?: HeatmapService,
  realtime?: RealtimePublisher,
): Router {
  const router = Router();

  router.get('/', validate({ query: FleetQuerySchema }), async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof FleetQuerySchema>;
      const where: Prisma.BusWhereInput = {
        ...(q.routeId ? { assignedRouteId: q.routeId } : {}),
        ...(q.operationalStatus ? { operationalStatus: q.operationalStatus } : {}),
        ...(q.connectivityStatus ? { connectivityStatus: q.connectivityStatus } : {}),
        ...(q.search
          ? {
              OR: [
                { fleetNumber: { contains: q.search, mode: 'insensitive' } },
                { registrationPlate: { contains: q.search, mode: 'insensitive' } },
                { model: { contains: q.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const onlineSet = new Set(await redis.smembers(keys.busesOnline()));

      const [items, total, allActiveBuses] = await Promise.all([
        prisma.bus.findMany({
          where,
          orderBy: { fleetNumber: 'asc' },
          skip: (q.page - 1) * q.limit,
          take: q.limit,
          include: {
            assignedRoute: {
              select: { id: true, code: true, name: true, colorHex: true },
            },
            device: {
              select: { id: true, deviceUid: true, status: true, lastHeartbeatAt: true },
            },
          },
        }),
        prisma.bus.count({ where }),
        prisma.bus.findMany({
          where: { operationalStatus: { not: 'RETIRED' } },
          select: { id: true, operationalStatus: true },
        }),
      ]);

      const syncedItems = items.map((b) => ({
        ...b,
        connectivityStatus:
          b.operationalStatus === 'RETIRED'
            ? ('OFFLINE' as const)
            : onlineSet.has(b.id)
              ? ('ONLINE' as const)
              : ('OFFLINE' as const),
      }));

      const summary = {
        total: allActiveBuses.length,
        online: allActiveBuses.filter((b) => onlineSet.has(b.id)).length,
        offline: allActiveBuses.filter((b) => !onlineSet.has(b.id)).length,
        maintenance: allActiveBuses.filter((b) => b.operationalStatus === 'MAINTENANCE').length,
      };

      res.json({
        data: syncedItems,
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

  router.get('/:id', validate({ params: IdParamSchema }), async (req, res, next) => {
    try {
      const bus = await prisma.bus.findUnique({
        where: { id: req.params.id },
        include: {
          assignedRoute: {
            select: { id: true, code: true, name: true, colorHex: true, maxSpeedKmh: true },
          },
          device: {
            select: {
              id: true,
              deviceUid: true,
              apiKeyPrefix: true,
              status: true,
              lastHeartbeatAt: true,
            },
          },
        },
      });
      if (!bus) throw new NotFoundError('Bus not found');
      const isOnlineInRedis =
        bus.operationalStatus !== 'RETIRED' &&
        (await redis.sismember(keys.busesOnline(), bus.id)) === 1;
      res.json({
        data: {
          ...bus,
          connectivityStatus: isOnlineInRedis ? 'ONLINE' : 'OFFLINE',
        },
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ body: CreateBusSchema }),
    async (req, res, next) => {
      try {
        const created = await prisma.bus.create({
          data: {
            fleetNumber: req.body.fleetNumber.trim(),
            registrationPlate: req.body.registrationPlate.trim(),
            model: req.body.model.trim(),
            capacity: req.body.capacity,
            assignedRouteId: req.body.assignedRouteId ?? null,
            operationalStatus: req.body.operationalStatus,
            isSimulated: true,
          },
          include: {
            assignedRoute: { select: { id: true, code: true, name: true, colorHex: true } },
          },
        });
        await auditService.recordFromRequest(req, 'BUS_CREATED', 'bus', created.id, {
          fleetNumber: created.fleetNumber,
        });
        res
          .status(201)
          .json({ data: created, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ params: IdParamSchema, body: UpdateBusSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.bus.findUnique({
          where: { id: req.params.id },
          include: { device: { select: { deviceUid: true } } },
        });
        if (!existing) throw new NotFoundError('Bus not found');

        const updated = await prisma.bus.update({
          where: { id: req.params.id },
          data: req.body,
          include: {
            assignedRoute: { select: { id: true, code: true, name: true, colorHex: true } },
            device: { select: { id: true, deviceUid: true, status: true } },
          },
        });

        if (existing.device?.deviceUid) {
          await redis.del(keys.deviceAuth(existing.device.deviceUid));
        }

        await auditService.recordFromRequest(req, 'BUS_UPDATED', 'bus', updated.id, req.body);
        res.json({ data: updated, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/:id',
    requireRole('ADMIN'),
    validate({ params: IdParamSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.bus.findUnique({
          where: { id: req.params.id },
          include: { device: { select: { deviceUid: true } } },
        });
        if (!existing) throw new NotFoundError('Bus not found');

        const retired = await prisma.bus.update({
          where: { id: req.params.id },
          data: { operationalStatus: 'RETIRED' },
        });

        if (existing.device?.deviceUid) {
          await redis.del(keys.deviceAuth(existing.device.deviceUid));
        }

        if (lua) {
          await redis.del(keys.busTtl(retired.id));
          const [marked, prevHex, remainingCount] = await lua.markBusOffline(
            [
              keys.busLive(retired.id),
              keys.busTtl(retired.id),
              keys.busesOnline(),
              keys.busH3(retired.id),
              keys.h3Counts(),
            ],
            [retired.id],
          );

          if (marked === 1 && realtime) {
            const nowIso = new Date().toISOString();
            realtime.emitAll(SOCKET_EVENTS.BUS_OFFLINE, {
              busId: retired.id,
              fleetNumber: retired.fleetNumber,
              routeId: retired.assignedRouteId,
              lastSeenAt: nowIso,
            });
            if (prevHex) {
              const updatedCells: HeatmapCell[] =
                remainingCount > 0 && heatmapService
                  ? [heatmapService.buildCell(prevHex, remainingCount)]
                  : [];
              const removedCells = remainingCount > 0 ? [] : [prevHex];
              const totalOnlineBuses = await redis.scard(keys.busesOnline());
              const delta: HeatmapDeltaEvent = {
                resolution: H3_PRIMARY_RESOLUTION,
                updatedCells,
                removedCells,
                totalOnlineBuses,
              };
              realtime.emitAll(SOCKET_EVENTS.HEATMAP_UPDATE, delta);
            }
          }
        }

        await auditService.recordFromRequest(req, 'BUS_RETIRED', 'bus', retired.id, {
          fleetNumber: retired.fleetNumber,
        });
        res.json({ data: retired, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
