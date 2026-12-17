import { Router } from 'express';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { safePlainText } from '@transitpulse/shared';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { NotFoundError } from '../../common/errors.js';
import type { RedisKeys } from '../../infrastructure/redis.js';
import type { AuditService } from '../audit/audit.service.js';

const StopInputSchema = z
  .object({
    sequenceOrder: z.number().int().min(1),
    name: safePlainText(2, 120),
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  })
  .strict();

const CreateRouteSchema = z
  .object({
    code: safePlainText(2, 20),
    name: safePlainText(3, 120),
    colorHex: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .default('#0EA5E9'),
    maxSpeedKmh: z.number().int().min(10).max(140).default(60),
    deviationThresholdMeters: z.number().int().min(20).max(2000).default(150),
    waypoints: z
      .array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]))
      .min(2),
    stops: z.array(StopInputSchema).min(2),
  })
  .strict();

const UpdateRouteSchema = z
  .object({
    name: safePlainText(3, 120).optional(),
    colorHex: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .optional(),
    maxSpeedKmh: z.number().int().min(10).max(140).optional(),
    deviationThresholdMeters: z.number().int().min(20).max(2000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const IdParamSchema = z.object({ id: z.string().uuid() });

interface RouteRow {
  id: string;
  code: string;
  name: string;
  color_hex: string;
  geojson: string;
  distance_meters: number;
  max_speed_kmh: number;
  deviation_threshold_meters: number;
  is_active: boolean;
  is_simulated: boolean;
  created_at: Date;
  updated_at: Date;
  bus_count: bigint;
  online_bus_count: bigint;
}

export function createRoutesRouter(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
  auditService: AuditService,
): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const [rows, onlineIds] = await Promise.all([
        prisma.$queryRaw<RouteRow[]>(Prisma.sql`
          SELECT
            r.id,
            r.code,
            r.name,
            r.color_hex,
            ST_AsGeoJSON(r.geom) AS geojson,
            r.distance_meters,
            r.max_speed_kmh,
            r.deviation_threshold_meters,
            r.is_active,
            r.is_simulated,
            r.created_at,
            r.updated_at,
            COUNT(b.id) FILTER (WHERE b.operational_status <> 'RETIRED') AS bus_count,
            0::bigint AS online_bus_count
          FROM routes r
          LEFT JOIN buses b ON b.assigned_route_id = r.id
          GROUP BY r.id
          ORDER BY r.code ASC
        `),
        redis.smembers(keys.busesOnline()),
      ]);

      const onlineSet = new Set(onlineIds);
      const activeBuses = await prisma.bus.findMany({
        where: { operationalStatus: { not: 'RETIRED' }, assignedRouteId: { not: null } },
        select: { id: true, assignedRouteId: true },
      });
      const onlineByRoute = new Map<string, number>();
      for (const b of activeBuses) {
        if (b.assignedRouteId && onlineSet.has(b.id)) {
          onlineByRoute.set(b.assignedRouteId, (onlineByRoute.get(b.assignedRouteId) ?? 0) + 1);
        }
      }

      const stops = await prisma.stop.findMany({
        orderBy: [{ routeId: 'asc' }, { sequenceOrder: 'asc' }],
        select: {
          id: true,
          routeId: true,
          sequenceOrder: true,
          name: true,
          latitude: true,
          longitude: true,
        },
      });

      const stopsByRoute = new Map<string, typeof stops>();
      for (const s of stops) {
        const list = stopsByRoute.get(s.routeId) ?? [];
        list.push(s);
        stopsByRoute.set(s.routeId, list);
      }

      const data = rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        colorHex: r.color_hex,
        geometry: JSON.parse(r.geojson),
        distanceMeters: r.distance_meters,
        maxSpeedKmh: r.max_speed_kmh,
        deviationThresholdMeters: r.deviation_threshold_meters,
        isActive: r.is_active,
        isSimulated: r.is_simulated,
        busCount: Number(r.bus_count),
        onlineBusCount: onlineByRoute.get(r.id) ?? 0,
        stops: stopsByRoute.get(r.id) ?? [],
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));

      res.json({ data, meta: { requestId: req.requestId, simulated: true } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', validate({ params: IdParamSchema }), async (req, res, next) => {
    try {
      const [rows, onlineIds, routeBuses] = await Promise.all([
        prisma.$queryRaw<RouteRow[]>(Prisma.sql`
          SELECT
            r.id, r.code, r.name, r.color_hex, ST_AsGeoJSON(r.geom) AS geojson,
            r.distance_meters, r.max_speed_kmh, r.deviation_threshold_meters,
            r.is_active, r.is_simulated, r.created_at, r.updated_at,
            COUNT(b.id) FILTER (WHERE b.operational_status <> 'RETIRED') AS bus_count,
            0::bigint AS online_bus_count
          FROM routes r
          LEFT JOIN buses b ON b.assigned_route_id = r.id
          WHERE r.id = ${req.params.id}::uuid
          GROUP BY r.id
        `),
        redis.smembers(keys.busesOnline()),
        prisma.bus.findMany({
          where: { assignedRouteId: req.params.id, operationalStatus: { not: 'RETIRED' } },
          select: { id: true },
        }),
      ]);

      if (rows.length === 0) throw new NotFoundError('Route not found');
      const r = rows[0];
      const onlineSet = new Set(onlineIds);
      const onlineBusCount = routeBuses.filter((b) => onlineSet.has(b.id)).length;
      const stops = await prisma.stop.findMany({
        where: { routeId: r.id },
        orderBy: { sequenceOrder: 'asc' },
        select: {
          id: true,
          routeId: true,
          sequenceOrder: true,
          name: true,
          latitude: true,
          longitude: true,
        },
      });

      res.json({
        data: {
          id: r.id,
          code: r.code,
          name: r.name,
          colorHex: r.color_hex,
          geometry: JSON.parse(r.geojson),
          distanceMeters: r.distance_meters,
          maxSpeedKmh: r.max_speed_kmh,
          deviationThresholdMeters: r.deviation_threshold_meters,
          isActive: r.is_active,
          isSimulated: r.is_simulated,
          busCount: Number(r.bus_count),
          onlineBusCount,
          stops,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        },
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    requireRole('ADMIN'),
    validate({ body: CreateRouteSchema }),
    async (req, res, next) => {
      try {
        const body = req.body as z.infer<typeof CreateRouteSchema>;
        const lineCoords = body.waypoints.map(([lat, lng]) => `${lng} ${lat}`).join(', ');
        const wkt = `LINESTRING(${lineCoords})`;

        const created = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
          INSERT INTO routes (
            code, name, color_hex, geom, distance_meters,
            max_speed_kmh, deviation_threshold_meters, is_active, is_simulated
          )
          VALUES (
            ${body.code.trim()},
            ${body.name.trim()},
            ${body.colorHex},
            ST_GeomFromText(${wkt}, 4326),
            ROUND(ST_Length(ST_GeomFromText(${wkt}, 4326)::geography))::int,
            ${body.maxSpeedKmh},
            ${body.deviationThresholdMeters},
            true,
            true
          )
          RETURNING id
        `);
        const routeId = created[0].id;

        for (const s of body.stops) {
          await prisma.$executeRaw(Prisma.sql`
            INSERT INTO stops (route_id, sequence_order, name, location, latitude, longitude)
            VALUES (
              ${routeId}::uuid,
              ${s.sequenceOrder},
              ${s.name},
              ST_SetSRID(ST_MakePoint(${s.longitude}::double precision, ${s.latitude}::double precision), 4326),
              ${s.latitude},
              ${s.longitude}
            )
          `);
        }

        await auditService.recordFromRequest(req, 'ROUTE_CREATED', 'route', routeId, {
          code: body.code,
          name: body.name,
        });

        res.status(201).json({
          data: { id: routeId, code: body.code },
          meta: { requestId: req.requestId, simulated: true },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id',
    requireRole('ADMIN', 'OPERATOR'),
    validate({ params: IdParamSchema, body: UpdateRouteSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.route.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('Route not found');

        const updated = await prisma.route.update({
          where: { id: req.params.id },
          data: req.body,
          select: {
            id: true,
            code: true,
            name: true,
            colorHex: true,
            distanceMeters: true,
            maxSpeedKmh: true,
            deviationThresholdMeters: true,
            isActive: true,
            updatedAt: true,
          },
        });

        await auditService.recordFromRequest(req, 'ROUTE_UPDATED', 'route', updated.id, req.body);

        // Invalidate cached device auth hashes on this route so updated maxSpeedKmh / deviationThresholdMeters apply immediately
        const routeDevices = await prisma.gpsDevice.findMany({
          where: { bus: { assignedRouteId: updated.id } },
          select: { deviceUid: true },
        });
        if (routeDevices.length > 0) {
          await redis.del(...routeDevices.map((d) => keys.deviceAuth(d.deviceUid))).catch(() => {});
        }

        res.json({ data: updated, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
