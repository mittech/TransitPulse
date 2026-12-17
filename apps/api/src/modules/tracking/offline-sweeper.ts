import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { SOCKET_EVENTS, type HeatmapCell, type HeatmapDeltaEvent } from '@transitpulse/shared';
import type { LuaScriptRunner, RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import { HeatmapService, H3_PRIMARY_RESOLUTION } from '../heatmap/heatmap.service.js';
import { logger } from '../../config/logger.js';

export class OfflineSweeper {
  private sweepTimer: NodeJS.Timeout | null = null;
  private reconcileTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
    private readonly lua: LuaScriptRunner,
    private readonly heatmapService: HeatmapService,
    private readonly realtime: RealtimePublisher,
  ) {}

  async sweepOnce(): Promise<string[]> {
    const onlineIds = await this.redis.smembers(this.keys.busesOnline());
    if (onlineIds.length === 0) return [];

    const ttlPipeline = this.redis.pipeline();
    for (const busId of onlineIds) {
      ttlPipeline.exists(this.keys.busTtl(busId));
    }
    const ttlResults = await ttlPipeline.exec();

    const expiredIds: string[] = [];
    onlineIds.forEach((busId, idx) => {
      const exists = ttlResults?.[idx]?.[1];
      if (exists === 0) {
        expiredIds.push(busId);
      }
    });

    if (expiredIds.length === 0) return [];

    const transitionedOffline: string[] = [];
    const updatedCells: HeatmapCell[] = [];
    const removedCells: string[] = [];

    for (const busId of expiredIds) {
      const [marked, prevHex, remainingCount] = await this.lua.markBusOffline(
        [
          this.keys.busLive(busId),
          this.keys.busTtl(busId),
          this.keys.busesOnline(),
          this.keys.busH3(busId),
          this.keys.h3Counts(),
        ],
        [busId],
      );

      if (marked === 1) {
        transitionedOffline.push(busId);
        if (prevHex) {
          if (remainingCount > 0) {
            updatedCells.push(this.heatmapService.buildCell(prevHex, remainingCount));
          } else {
            removedCells.push(prevHex);
          }
        }
      }
    }

    if (transitionedOffline.length > 0) {
      // Single batched PostgreSQL status update & single Redis HMGET pipeline (eliminates N+1 queries)
      const metaPipe = this.redis.pipeline();
      for (const busId of transitionedOffline) {
        metaPipe.hmget(this.keys.busLive(busId), 'fleetNumber', 'routeId', 'lastSeenAt');
      }

      const [metaResults] = await Promise.all([
        metaPipe.exec(),
        this.prisma.bus.updateMany({
          where: { id: { in: transitionedOffline } },
          data: { connectivityStatus: 'OFFLINE' },
        }),
      ]);

      transitionedOffline.forEach((busId, idx) => {
        const liveMeta = (metaResults?.[idx]?.[1] as (string | null)[] | undefined) ?? [];
        this.realtime.emitAll(SOCKET_EVENTS.BUS_OFFLINE, {
          busId,
          fleetNumber: liveMeta[0] || busId,
          routeId: liveMeta[1] || null,
          lastSeenAt: liveMeta[2] || new Date().toISOString(),
          reason: 'ttl_expired',
        });
      });
    }

    if (updatedCells.length > 0 || removedCells.length > 0) {
      const onlineCount = await this.redis.scard(this.keys.busesOnline());
      const delta: HeatmapDeltaEvent = {
        resolution: H3_PRIMARY_RESOLUTION,
        updatedCells,
        removedCells,
        totalOnlineBuses: onlineCount,
      };
      this.realtime.emitAll(SOCKET_EVENTS.HEATMAP_UPDATE, delta);
    }

    if (transitionedOffline.length > 0) {
      logger.info(
        { count: transitionedOffline.length, busIds: transitionedOffline },
        'Buses marked offline',
      );
    }

    return transitionedOffline;
  }

  start(sweepIntervalMs: number, reconcileIntervalMs: number): void {
    if (this.sweepTimer) return;
    void this.heatmapService.reconcile().catch((err) => {
      logger.error({ err }, 'Initial heatmap reconciliation failed');
    });

    this.sweepTimer = setInterval(() => {
      void this.sweepOnce().catch((err) => {
        logger.error({ err }, 'Offline sweep failed');
      });
    }, sweepIntervalMs);

    this.reconcileTimer = setInterval(() => {
      void this.heatmapService.reconcile().catch((err) => {
        logger.error({ err }, 'Periodic heatmap reconciliation failed');
      });
    }, reconcileIntervalMs);
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }
}
