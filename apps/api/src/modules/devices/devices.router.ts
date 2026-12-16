import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { DeviceStatusSchema } from '@transitpulse/shared';
import { getEnv } from '../../config/env.js';
import { generateDeviceApiKey, hashDeviceApiKey } from '../../common/crypto.js';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { NotFoundError } from '../../common/errors.js';
import type { RedisKeys } from '../../infrastructure/redis.js';
import type { AuditService } from '../audit/audit.service.js';

const CreateDeviceSchema = z
  .object({
    deviceUid: z.string().min(3).max(40),
    firmwareVersion: z.string().min(2).max(40).default('SIM-v1.0.0'),
    busId: z.string().uuid().nullable().optional(),
  })
  .strict();

const UpdateDeviceSchema = z
  .object({
    status: DeviceStatusSchema.optional(),
    firmwareVersion: z.string().min(2).max(40).optional(),
    busId: z.string().uuid().nullable().optional(),
  })
  .strict();

const IdParamSchema = z.object({ id: z.string().uuid() });

export function createDevicesRouter(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
  auditService: AuditService,
): Router {
  const router = Router();

  router.get('/', async (req, res, next) => {
    try {
      const devices = await prisma.gpsDevice.findMany({
        orderBy: { deviceUid: 'asc' },
        select: {
          id: true,
          deviceUid: true,
          apiKeyPrefix: true,
          firmwareVersion: true,
          busId: true,
          status: true,
          lastHeartbeatAt: true,
          isSimulated: true,
          createdAt: true,
          updatedAt: true,
          bus: {
            select: {
              id: true,
              fleetNumber: true,
              registrationPlate: true,
              connectivityStatus: true,
            },
          },
        },
      });
      res.json({ data: devices, meta: { requestId: req.requestId, simulated: true } });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    requireRole('ADMIN'),
    validate({ body: CreateDeviceSchema }),
    async (req, res, next) => {
      try {
        const env = getEnv();
        const { rawKey, prefix } = generateDeviceApiKey();
        const apiKeyHash = hashDeviceApiKey(rawKey, env.DEVICE_KEY_PEPPER);

        const created = await prisma.gpsDevice.create({
          data: {
            deviceUid: req.body.deviceUid.trim(),
            apiKeyHash,
            apiKeyPrefix: prefix,
            firmwareVersion: req.body.firmwareVersion,
            busId: req.body.busId ?? null,
            status: 'ACTIVE',
            isSimulated: true,
          },
          select: {
            id: true,
            deviceUid: true,
            apiKeyPrefix: true,
            firmwareVersion: true,
            busId: true,
            status: true,
            isSimulated: true,
            createdAt: true,
          },
        });

        await auditService.recordFromRequest(req, 'DEVICE_PROVISIONED', 'gps_device', created.id, {
          deviceUid: created.deviceUid,
          busId: created.busId,
        });

        res.status(201).json({
          data: {
            ...created,
            apiKey: rawKey, // Shown once only on provisioning
          },
          meta: { requestId: req.requestId, simulated: true },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id',
    requireRole('ADMIN'),
    validate({ params: IdParamSchema, body: UpdateDeviceSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.gpsDevice.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('GPS device not found');

        const updated = await prisma.gpsDevice.update({
          where: { id: req.params.id },
          data: req.body,
          select: {
            id: true,
            deviceUid: true,
            apiKeyPrefix: true,
            firmwareVersion: true,
            busId: true,
            status: true,
            lastHeartbeatAt: true,
            isSimulated: true,
            updatedAt: true,
            bus: { select: { id: true, fleetNumber: true } },
          },
        });

        await redis.del(keys.deviceAuth(updated.deviceUid));
        await auditService.recordFromRequest(
          req,
          'DEVICE_UPDATED',
          'gps_device',
          updated.id,
          req.body,
        );

        res.json({ data: updated, meta: { requestId: req.requestId, simulated: true } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/:id/rotate-key',
    requireRole('ADMIN'),
    validate({ params: IdParamSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.gpsDevice.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('GPS device not found');

        const env = getEnv();
        const { rawKey, prefix } = generateDeviceApiKey();
        const apiKeyHash = hashDeviceApiKey(rawKey, env.DEVICE_KEY_PEPPER);

        const updated = await prisma.gpsDevice.update({
          where: { id: req.params.id },
          data: { apiKeyHash, apiKeyPrefix: prefix },
          select: {
            id: true,
            deviceUid: true,
            apiKeyPrefix: true,
            status: true,
            updatedAt: true,
          },
        });

        await redis.del(keys.deviceAuth(updated.deviceUid));
        await auditService.recordFromRequest(req, 'DEVICE_KEY_ROTATED', 'gps_device', updated.id, {
          deviceUid: updated.deviceUid,
          newPrefix: prefix,
        });

        res.json({
          data: {
            ...updated,
            apiKey: rawKey, // Shown once only on rotation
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
