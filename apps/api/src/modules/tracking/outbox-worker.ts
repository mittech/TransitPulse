import { logger } from '../../config/logger.js';
import type { TrackingService } from './tracking.service.js';

/**
 * Background worker that drains due TelemetryOutbox entries
 * (PENDING backoff retries or stale PROCESSING crash leftovers) into Redis/downstream systems.
 */
export class TelemetryOutboxWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(private readonly trackingService: TrackingService) {}

  start(pollIntervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runOnceSafe();
    }, pollIntervalMs);
    this.timer.unref?.();
    logger.info({ pollIntervalMs }, 'TelemetryOutboxWorker started');
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runOnceSafe() {
    if (this.isRunning) return null;
    this.isRunning = true;
    try {
      const result = await this.trackingService.processPendingOutboxBatch();
      if (result.claimed > 0) {
        logger.info(result, 'Processed telemetry outbox batch');
      }
      return result;
    } catch (err) {
      logger.error({ err }, 'TelemetryOutboxWorker cycle failed');
      return null;
    } finally {
      this.isRunning = false;
    }
  }
}
