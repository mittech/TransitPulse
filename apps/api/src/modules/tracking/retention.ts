import type { PrismaClient } from '@prisma/client';
import { logger } from '../../config/logger.js';

export const DEFAULT_RETENTION_BATCH_SIZE = 5000;

export class TelemetryRetentionJob {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly prisma: PrismaClient) {}

  async purgeExpiredOnce(
    retentionDays: number,
    batchSize = DEFAULT_RETENTION_BATCH_SIZE,
  ): Promise<number> {
    if (this.running) return 0;
    this.running = true;

    let totalDeleted = 0;
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);

    try {
      while (true) {
        const deleted = await this.prisma.$executeRaw`
          DELETE FROM telemetry_points
          WHERE id IN (
            SELECT id FROM telemetry_points
            WHERE recorded_at < ${cutoff}
            LIMIT ${batchSize}
          )
        `;
        totalDeleted += Number(deleted);
        if (Number(deleted) < batchSize) {
          break;
        }
      }

      if (totalDeleted > 0) {
        logger.info({ totalDeleted, retentionDays }, 'telemetry_retention_purged');
      }
      return totalDeleted;
    } finally {
      this.running = false;
    }
  }

  start(retentionDays: number, intervalMs: number): void {
    if (this.timer) return;
    void this.purgeExpiredOnce(retentionDays).catch((err) => {
      logger.error({ err }, 'Initial telemetry retention purge failed');
    });

    this.timer = setInterval(() => {
      void this.purgeExpiredOnce(retentionDays).catch((err) => {
        logger.error({ err }, 'Scheduled telemetry retention purge failed');
      });
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
