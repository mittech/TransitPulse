import { Router } from 'express';
import { requireRole } from '../../common/middleware/auth.js';
import type { HeatmapService } from './heatmap.service.js';
import type { AuditService } from '../audit/audit.service.js';

export function createHeatmapRouter(
  heatmapService: HeatmapService,
  auditService: AuditService,
): Router {
  const router = Router();

  router.get('/live', async (req, res, next) => {
    try {
      const snapshot = await heatmapService.getLiveHeatmap();
      res.json({
        data: snapshot,
        meta: { requestId: req.requestId, simulated: true },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reconcile', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const report = await heatmapService.reconcile();
      await auditService.recordFromRequest(req, 'HEATMAP_RECONCILED', 'heatmap', 'res8', report);
      res.json({
        data: report,
        meta: { requestId: req.requestId },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
