import { latLngToCell, cellToBoundary, cellToLatLng } from 'h3-js';
import type { Redis } from 'ioredis';
import type { HeatmapCell, HeatmapSnapshot } from '@transitpulse/shared';
import {
  createLuaScriptRunner,
  type LuaScriptRunner,
  type RedisKeys,
} from '../../infrastructure/redis.js';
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
  private readonly lua: LuaScriptRunner;

  constructor(
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
    lua?: LuaScriptRunner,
  ) {
    this.lua = lua ?? createLuaScriptRunner(redis);
  }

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
   * Atomic Lua reconciliation: computes expected H3 counts from tp:buses:online -> tp:bus:h3:{busId}
   * and repairs tp:h3:res8:counts inside a single Redis EVALSHA step so concurrent moves never overwrite drift.
   */
  async reconcile(): Promise<ReconciliationReport> {
    const [onlineBusCount, repairedCells, removedOrphanCells, totalBefore, totalAfter] =
      await this.lua.reconcileHeatmap(
        [this.keys.busesOnline(), this.keys.h3Counts()],
        [this.keys.busH3('')],
      );

    if (repairedCells > 0 || removedOrphanCells > 0) {
      logger.warn(
        { repairedCells, removedOrphanCells, onlineBusCount, totalBefore, totalAfter },
        'heatmap_reconciliation_drift_repaired',
      );
    }

    return {
      onlineBusCount,
      repairedCells,
      removedOrphanCells,
      totalBefore,
      totalAfter,
    };
  }
}
