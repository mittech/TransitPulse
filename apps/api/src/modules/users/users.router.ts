import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { UserRoleSchema, safePlainText } from '@transitpulse/shared';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import { hashPassword } from '../../common/crypto.js';
import { NotFoundError } from '../../common/errors.js';
import type { Redis } from 'ioredis';
import type { RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import type { AuditService } from '../audit/audit.service.js';

const CreateUserSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    fullName: safePlainText(2, 100),
    role: UserRoleSchema,
  })
  .strict();

const UpdateUserSchema = z
  .object({
    fullName: safePlainText(2, 100).optional(),
    role: UserRoleSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const IdParamSchema = z.object({ id: z.string().uuid() });

export function createUsersRouter(
  prisma: PrismaClient,
  redis: Redis,
  keys: RedisKeys,
  auditService: AuditService,
  realtime?: RealtimePublisher,
): Router {
  const router = Router();

  router.get('/', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const users = await prisma.user.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
        },
      });
      res.json({ data: users, meta: { requestId: req.requestId } });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    requireRole('ADMIN'),
    validate({ body: CreateUserSchema }),
    async (req, res, next) => {
      try {
        const passwordHash = await hashPassword(req.body.password);
        const created = await prisma.user.create({
          data: {
            email: req.body.email.trim().toLowerCase(),
            passwordHash,
            fullName: req.body.fullName.trim(),
            role: req.body.role,
          },
          select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
            isActive: true,
            createdAt: true,
          },
        });
        await auditService.recordFromRequest(req, 'USER_CREATED', 'user', created.id, {
          email: created.email,
          role: created.role,
        });
        res.status(201).json({ data: created, meta: { requestId: req.requestId } });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    '/:id',
    requireRole('ADMIN'),
    validate({ params: IdParamSchema, body: UpdateUserSchema }),
    async (req, res, next) => {
      try {
        const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
        if (!existing) throw new NotFoundError('User not found');

        const updated = await prisma.user.update({
          where: { id: req.params.id },
          data: {
            ...(req.body.fullName !== undefined ? { fullName: req.body.fullName } : {}),
            ...(req.body.role !== undefined ? { role: req.body.role } : {}),
            ...(req.body.isActive !== undefined ? { isActive: req.body.isActive } : {}),
          },
          select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
            isActive: true,
            updatedAt: true,
          },
        });

        if (req.body.isActive === false || (req.body.role && req.body.role !== existing.role)) {
          await prisma.refreshToken.updateMany({
            where: { userId: existing.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          realtime?.disconnectUser(
            existing.id,
            req.body.isActive === false ? 'ACCOUNT_INACTIVE' : 'ROLE_CHANGED',
          );
        }
        await redis.del(keys.userStatus(existing.id));

        await auditService.recordFromRequest(req, 'USER_UPDATED', 'user', updated.id, req.body);
        res.json({ data: updated, meta: { requestId: req.requestId } });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
