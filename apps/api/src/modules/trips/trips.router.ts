import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@prisma/client';
import { TripStatusSchema } from '@transitpulse/shared';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { ConflictError, NotFoundError } from '../../common/errors.js';
import type { AuditService } from '../audit/audit.service.js';

const TripsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  busId: z.string().uuid().optional(),
  routeId: z.string().uuid().optional(),
  status: TripStatusSchema.optional(),
});

const CreateTripSchema = z
  .object({
    busId: z.string().uuid(),
    routeId: z.string().uuid(),
    status: z.enum(['SCHEDULED', 'IN_PROGRESS']).default('IN_PROGRESS'),
  })
  .strict();

const TelemetryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(5000).default(1500),
});

const IdParamSchema = z.object({ id: z.string().uuid() });

export function createTripsRouter(prisma: PrismaClient, auditService: AuditService): Router {
  const router = Router();

  router.get('/', validate({ query: TripsQuerySchema }), async (req, res, next) => {
    try {
      const q = req.query as unknown as z.infer<typeof TripsQuerySchema>;
      const where: Prisma.TripWhereInput = {
        ...(q.busId ? { busId: q.busId } : {}),
        ...(q.routeId ? { routeId: q.routeId } : {}),
        ...(q.status ? { status: q.status } : {}),
      };

      const [items, total] = await Promise.all([
        prisma.trip.findMany({
          where,
          orderBy: { startedAt: 'desc' },
          skip: (q.page - 1) * q.limit,
          take: q.limit,
          include: {
            bus: { select: { id: true, fleetNumber: true, registrationPlate: true } },
            route: { select: { id: true, code: true, name: true, colorHex: true } },
          },
        }),
        prisma.trip.count({ where }),
      ]);

      res.json({
        data: items,
        pagination: {
          page: q.page,
          limit: q.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / q.limit)),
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
    validate({ body: CreateTripSchema }),
    async (req, res, next) => {
      try {
        if (req.body.status === 'IN_PROGRESS') {
          const activeExisting = await prisma.trip.findFirst({
            where: { busId: req.body.busId, status: 'IN_PROGRESS' },
            select: { id: true },
          });
          if (activeExisting) {
            throw new ConflictError('Bus already has an active IN_PROGRESS trip');
          }
        }
        const created = await prisma.trip.create({
          data: {
            busId: req.body.busId,
            routeId: req.body.routeId,
            status: req.body.status,
          },
          include: {
            bus: { select: { id: true, fleetNumber: true } },
            route: { select: { id: true, code: true, name: true } },
          },
        });
        await auditService.recordFromRequest(req, 'TRIP_STARTED', 'trip', created.id, {
          busId: created.busId,
          routeId: created.routeId,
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
    '/:id/complete',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ params: IdParamSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.trip.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('Trip not found');

        const updated = await prisma.trip.update({
          where: { id: req.params.id },
          data: { status: 'COMPLETED', endedAt: new Date() },
        });
        await auditService.recordFromRequest(req, 'TRIP_COMPLETED', 'trip', updated.id);
        res.json({ data: updated, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:id/telemetry',
    validate({ params: IdParamSchema, query: TelemetryQuerySchema }),
    async (req, res, next) => {
      try {
        const q = req.query as unknown as z.infer<typeof TelemetryQuerySchema>;
        const trip = await prisma.trip.findUnique({
          where: { id: req.params.id },
          include: {
            bus: { select: { id: true, fleetNumber: true, registrationPlate: true } },
            route: { select: { id: true, code: true, name: true, colorHex: true } },
          },
        });
        if (!trip) throw new NotFoundError('Trip not found');

        const routeGeom = await prisma.$queryRaw<{ geojson: string }[]>(Prisma.sql`
          SELECT ST_AsGeoJSON(geom) AS geojson FROM routes WHERE id = ${trip.routeId}::uuid
        `);

        const [points, totalPoints] = await Promise.all([
          prisma.telemetryPoint.findMany({
            where: { tripId: trip.id },
            orderBy: { recordedAt: 'asc' },
            take: q.limit,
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
          }),
          prisma.telemetryPoint.count({ where: { tripId: trip.id } }),
        ]);

        res.json({
          data: {
            trip,
            plannedGeometry: routeGeom[0] ? JSON.parse(routeGeom[0].geojson) : null,
            totalPoints,
            truncated: totalPoints > points.length,
            points: points.map((p) => ({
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
    },
  );

  return router;
}
