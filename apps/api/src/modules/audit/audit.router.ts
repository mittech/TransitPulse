import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../../common/middleware/auth.js';
import { validate } from '../../common/middleware/validate.js';
import type { AuditService } from './audit.service.js';

const AuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().max(100).optional(),
  resourceType: z.string().max(50).optional(),
  actorUserId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export function createAuditRouter(auditService: AuditService): Router {
  const router = Router();

  router.get(
    '/',
    requireRole('ADMIN'),
    validate({ query: AuditQuerySchema }),
    async (req, res, next) => {
      try {
        const q = req.query as unknown as z.infer<typeof AuditQuerySchema>;
        const { items, total } = await auditService.query({
          page: q.page,
          limit: q.limit,
          action: q.action,
          resourceType: q.resourceType,
          actorUserId: q.actorUserId,
          from: q.from ? new Date(q.from) : undefined,
          to: q.to ? new Date(q.to) : undefined,
        });

        res.json({
          data: items,
          pagination: {
            page: q.page,
            limit: q.limit,
            total,
            totalPages: Math.max(1, Math.ceil(total / q.limit)),
          },
          meta: { requestId: req.requestId },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
