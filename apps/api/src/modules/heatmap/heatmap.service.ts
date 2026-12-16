import { latLngToCell, cellToBoundary, cellToLatLng } from 'h3-js';
import type { Redis } from 'ioredis';
import type { HeatmapCell, HeatmapSnapshot } from '@transitpulse/shared';
import type { RedisKeys } from '../../infrastructure/redis.js';
import { logger } from '../../config/logger.js';

export const H3_PRIMARY_RESOLUTION = 8;

export interface ReconciliationReport {
  onlineBusCount: number;
  repairedCells: number;
  removedOrphanCells: number;
  totalBefore: number;
  totalAfter: number;
}

export class HeatmapService {
  constructor(
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
  ) {}

  computeHexIndex(latitude: number, longitude: number, resolution = H3_PRIMARY_RESOLUTION): string {
    return latLngToCell(latitude, longitude, resolution);
  }

  buildCell(h3Index: string, busCount: number): HeatmapCell {
    const center = cellToLatLng(h3Index);
    const boundary = cellToBoundary(h3Index);
    return {
      h3Index,
      busCount,
      center: [center[0], center[1]],
      boundary: boundary.map(([lat, lng]) => [lat, lng]),
    };
  }

  async getLiveHeatmap(): Promise<HeatmapSnapshot> {
    const [rawCounts, onlineCount] = await Promise.all([
      this.redis.hgetall(this.keys.h3Counts()),
      this.redis.scard(this.keys.busesOnline()),
    ]);

    const cells: HeatmapCell[] = [];
    for (const [h3Index, countStr] of Object.entries(rawCounts)) {
      const busCount = Number(countStr);
      if (busCount > 0) {
        cells.push(this.buildCell(h3Index, busCount));
      }
    }

    cells.sort((a, b) => b.busCount - a.busCount);

    return {
      resolution: H3_PRIMARY_RESOLUTION,
      totalOnlineBuses: onlineCount,
      cells,
    };
  }

  /**
   * Deterministic reconciliation: recomputes expected H3 counts from the authoritative
   * set of online buses in Redis (tp:buses:online -> tp:bus:h3:{busId}) and repairs any drift.
   */
  async reconcile(): Promise<ReconciliationReport> {
    const onlineIds = await this.redis.smembers(this.keys.busesOnline());
    const expected = new Map<string, number>();

    if (onlineIds.length > 0) {
      const pipeline = this.redis.pipeline();
      for (const busId of onlineIds) {
        pipeline.get(this.keys.busH3(busId));
      }
      const results = await pipeline.exec();
      results?.forEach(([, hex]) => {
        if (typeof hex === 'string' && hex.length > 0) {
          expected.set(hex, (expected.get(hex) ?? 0) + 1);
        }
      });
    }

    const currentRaw = await this.redis.hgetall(this.keys.h3Counts());
    let totalBefore = 0;
    let repairedCells = 0;
    let removedOrphanCells = 0;

    const countsKey = this.keys.h3Counts();
    const fixPipeline = this.redis.pipeline();

    for (const [hex, countStr] of Object.entries(currentRaw)) {
      const currentCount = Number(countStr);
      totalBefore += currentCount;
      const exp = expected.get(hex);
      if (!exp || exp <= 0) {
        fixPipeline.hdel(countsKey, hex);
        removedOrphanCells++;
      } else if (exp !== currentCount) {
        fixPipeline.hset(countsKey, hex, String(exp));
        repairedCells++;
      }
    }

    for (const [hex, exp] of expected.entries()) {
      if (!(hex in currentRaw) && exp > 0) {
        fixPipeline.hset(countsKey, hex, String(exp));
        repairedCells++;
      }
    }

    if (repairedCells > 0 || removedOrphanCells > 0) {
      await fixPipeline.exec();
      logger.warn(
        { repairedCells, removedOrphanCells, onlineBusCount: onlineIds.length },
        'heatmap_reconciliation_drift_repaired',
      );
    }

    const totalAfter = Array.from(expected.values()).reduce((acc, n) => acc + n, 0);

    return {
      onlineBusCount: onlineIds.length,
      repairedCells,
      removedOrphanCells,
      totalBefore,
      totalAfter,
    };
  }
}
