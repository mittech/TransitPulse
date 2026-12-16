import { Prisma, type PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import {
  SOCKET_EVENTS,
  type HeatmapCell,
  type HeatmapDeltaEvent,
  type LiveBusState,
  type TelemetryIngestInput,
} from '@transitpulse/shared';
import { getEnv } from '../../config/env.js';
import { ValidationError } from '../../common/errors.js';
import type { AuthenticatedDevice } from '../../common/middleware/auth.js';
import type { LuaScriptRunner, RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import type { HeatmapService } from '../heatmap/heatmap.service.js';
import type { AlertEngineService } from '../alerts/alert-engine.service.js';
import { H3_PRIMARY_RESOLUTION } from '../heatmap/heatmap.service.js';

export interface IngestResult {
  status: 'processed' | 'duplicate_ignored' | 'out_of_order_archived';
  reason?: string;
  busId: string;
  fleetNumber: string;
  h3Index?: string;
  connectivity?: 'ONLINE' | 'OFFLINE';
  alertsTriggered?: number;
  distanceExcluded?: boolean;
}

export interface StepDistanceEvaluation {
  stepDist: number;
  distanceExcluded: boolean;
  jumpMeters?: number;
  impliedKmh?: number | null;
  excludeReason?: string;
}

export const MAX_VALID_SEGMENT_SECONDS = 120;
export const MAX_VALID_SEGMENT_METERS = 2000;
export const MAX_VALID_IMPLIED_KMH = 130;

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Computes validated segment distance between consecutive chronological telemetry points.
 * Rejects teleportation jumps (e.g., simulator restart, overlapping streams, GPS spikes)
 * while allowing raw historical points to remain archived.
 */
export function evaluateValidatedSegmentDistance(params: {
  prevLat: number | null;
  prevLng: number | null;
  prevRecordedAtMs: number;
  nextLat: number;
  nextLng: number;
  nextRecordedAtMs: number;
}): StepDistanceEvaluation {
  if (
    params.prevLat === null ||
    params.prevLng === null ||
    !Number.isFinite(params.prevLat) ||
    !Number.isFinite(params.prevLng) ||
    Number.isNaN(params.prevRecordedAtMs)
  ) {
    return { stepDist: 0, distanceExcluded: false };
  }

  const dtSeconds = (params.nextRecordedAtMs - params.prevRecordedAtMs) / 1000;
  const d = haversineMeters(params.prevLat, params.prevLng, params.nextLat, params.nextLng);

  if (!Number.isFinite(d) || d <= 0) {
    return { stepDist: 0, distanceExcluded: false };
  }

  if (dtSeconds <= 0) {
    return {
      stepDist: 0,
      distanceExcluded: true,
      jumpMeters: Math.round(d),
      impliedKmh: null,
      excludeReason: 'non_positive_dt',
    };
  }

  const impliedKmh = (d / dtSeconds) * 3.6;

  if (dtSeconds > MAX_VALID_SEGMENT_SECONDS) {
    return {
      stepDist: 0,
      distanceExcluded: true,
      jumpMeters: Math.round(d),
      impliedKmh: Math.round(impliedKmh),
      excludeReason: 'telemetry_gap_exceeded',
    };
  }

  if (d > MAX_VALID_SEGMENT_METERS || impliedKmh > MAX_VALID_IMPLIED_KMH) {
    return {
      stepDist: 0,
      distanceExcluded: true,
      jumpMeters: Math.round(d),
      impliedKmh: Math.round(impliedKmh),
      excludeReason: 'unrealistic_teleport_jump',
    };
  }

  return { stepDist: d, distanceExcluded: false };
}

export class TrackingService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
    private readonly lua: LuaScriptRunner,
    private readonly heatmapService: HeatmapService,
    private readonly alertEngine: AlertEngineService,
    private readonly realtime: RealtimePublisher,
  ) {}

  private validateTimestamps(recordedAt: string, nowMs: number): Date {
    const recordedAtDate = new Date(recordedAt);
    const recordedAtMs = recordedAtDate.getTime();

    if (Number.isNaN(recordedAtMs)) {
      throw new ValidationError('Invalid recordedAt timestamp');
    }
    if (recordedAtMs > nowMs + 30_000) {
      throw new ValidationError('recordedAt cannot be more than 30 seconds in the future');
    }
    if (recordedAtMs < nowMs - 30 * 86400 * 1000) {
      throw new ValidationError('recordedAt is older than 30-day retention window');
    }

    return recordedAtDate;
  }

  private async archiveOutOfOrder(
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    recordedAtDate: Date,
  ): Promise<IngestResult> {
    const inserted = await this.prisma.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO telemetry_points (
        bus_id, device_id, trip_id, seq, recorded_at,
        latitude, longitude, location, speed_kmh, heading, h3_res8, is_out_of_order, raw_meta
      )
      VALUES (
        ${device.busId}::uuid,
        ${device.deviceId}::uuid,
        ${tripId}::uuid,
        ${BigInt(payload.seq)},
        ${recordedAtDate},
        ${payload.latitude},
        ${payload.longitude},
        ST_SetSRID(ST_MakePoint(${payload.longitude}::double precision, ${payload.latitude}::double precision), 4326),
        ${payload.speedKmh},
        ${payload.heading},
        ${h3Index},
        true,
        ${JSON.stringify({
          accuracyMeters: payload.accuracyMeters ?? null,
          ignition: payload.ignition ?? true,
          distanceExcluded: true,
          excludeReason: 'out_of_order',
        })}::jsonb
      )
      ON CONFLICT (device_id, recorded_at) DO NOTHING
      RETURNING id
    `);

    if (inserted.length === 0) {
      return {
        status: 'duplicate_ignored',
        reason: 'timestamp_already_recorded',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
      };
    }

    if (tripId) {
      await this.prisma.trip.update({
        where: { id: tripId },
        data: { pointCount: { increment: 1 } },
      });
    }

    return {
      status: 'out_of_order_archived',
      reason: 'older_than_live_timestamp',
      busId: device.busId,
      fleetNumber: device.fleetNumber,
      h3Index,
    };
  }

  private async insertPoint(
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    recordedAtDate: Date,
    distEval: StepDistanceEvaluation,
  ): Promise<bigint | null> {
    const inserted = await this.prisma.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO telemetry_points (
        bus_id, device_id, trip_id, seq, recorded_at,
        latitude, longitude, location, speed_kmh, heading, h3_res8, is_out_of_order, raw_meta
      )
      VALUES (
        ${device.busId}::uuid,
        ${device.deviceId}::uuid,
        ${tripId}::uuid,
        ${BigInt(payload.seq)},
        ${recordedAtDate},
        ${payload.latitude},
        ${payload.longitude},
        ST_SetSRID(ST_MakePoint(${payload.longitude}::double precision, ${payload.latitude}::double precision), 4326),
        ${payload.speedKmh},
        ${payload.heading},
        ${h3Index},
        false,
        ${JSON.stringify({
          accuracyMeters: payload.accuracyMeters ?? null,
          ignition: payload.ignition ?? true,
          ...(distEval.distanceExcluded
            ? {
                distanceExcluded: true,
                jumpMeters: distEval.jumpMeters,
                impliedKmh: distEval.impliedKmh,
                excludeReason: distEval.excludeReason,
              }
            : {}),
        })}::jsonb
      )
      ON CONFLICT (device_id, recorded_at) DO NOTHING
      RETURNING id
    `);

    return inserted[0]?.id ?? null;
  }

  private async promoteLiveState(
    liveKey: string,
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    recordedIso: string,
    nowIso: string,
  ): Promise<[number, number, string, number, string, number]> {
    const env = getEnv();
    return this.lua.updateBusLiveAndH3(
      [
        liveKey,
        this.keys.busTtl(device.busId),
        this.keys.busesOnline(),
        this.keys.busH3(device.busId),
        this.keys.h3Counts(),
      ],
      [
        device.busId,
        device.fleetNumber,
        device.registrationPlate,
        device.routeId ?? '',
        device.routeCode ?? '',
        device.routeName ?? '',
        tripId ?? '',
        String(payload.latitude),
        String(payload.longitude),
        String(payload.speedKmh),
        String(payload.heading),
        String(payload.seq),
        h3Index,
        recordedIso,
        nowIso,
        String(env.BUS_PRESENCE_TTL_SECONDS),
        String(device.isSimulated),
      ],
    );
  }

  private async updateRelationalState(
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    nowDate: Date,
    stepDist: number,
  ): Promise<void> {
    const dbUpdates: Promise<unknown>[] = [
      this.prisma.bus.update({
        where: { id: device.busId },
        data: {
          connectivityStatus: 'ONLINE',
          lastSeenAt: nowDate,
          lastLatitude: payload.latitude,
          lastLongitude: payload.longitude,
          lastSpeedKmh: payload.speedKmh,
          lastHeading: payload.heading,
          lastH3Index: h3Index,
        },
      }),
      this.prisma.gpsDevice.update({
        where: { id: device.deviceId },
        data: { lastHeartbeatAt: nowDate },
      }),
    ];

    if (tripId) {
      dbUpdates.push(
        this.prisma.$executeRaw(Prisma.sql`
          UPDATE trips
          SET
            point_count = point_count + 1,
            distance_meters = distance_meters + ${stepDist},
            max_speed_kmh = GREATEST(max_speed_kmh, ${payload.speedKmh}),
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ${tripId}::uuid
        `),
      );
    }

    await Promise.all(dbUpdates);
  }

  private async publishRealtime(
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    recordedIso: string,
    nowIso: string,
    luaResult: [number, number, string, number, string, number],
  ): Promise<void> {
    const [transitionedOnline, hexChanged, prevHex, prevHexCount, newHex, newHexCount] = luaResult;
    const livePayload: LiveBusState = {
      busId: device.busId,
      fleetNumber: device.fleetNumber,
      registrationPlate: device.registrationPlate,
      routeId: device.routeId,
      routeCode: device.routeCode,
      routeName: device.routeName,
      tripId,
      latitude: payload.latitude,
      longitude: payload.longitude,
      speedKmh: payload.speedKmh,
      heading: payload.heading,
      seq: payload.seq,
      h3Index,
      status: 'ONLINE',
      lastRecordedAt: recordedIso,
      lastSeenAt: nowIso,
      isSimulated: device.isSimulated,
    };

    if (transitionedOnline === 1) {
      this.realtime.emitAll(SOCKET_EVENTS.BUS_ONLINE, {
        busId: device.busId,
        fleetNumber: device.fleetNumber,
        routeId: device.routeId,
        lastSeenAt: nowIso,
      });
    }

    if (hexChanged === 1) {
      const updatedCells: HeatmapCell[] = [];
      const removedCells: string[] = [];

      if (newHex && newHexCount > 0) {
        updatedCells.push(this.heatmapService.buildCell(newHex, newHexCount));
      }
      if (prevHex) {
        if (prevHexCount > 0) {
          updatedCells.push(this.heatmapService.buildCell(prevHex, prevHexCount));
        } else {
          removedCells.push(prevHex);
        }
      }

      const onlineCount = await this.redis.scard(this.keys.busesOnline());
      const delta: HeatmapDeltaEvent = {
        resolution: H3_PRIMARY_RESOLUTION,
        updatedCells,
        removedCells,
        totalOnlineBuses: onlineCount,
      };
      this.realtime.emitAll(SOCKET_EVENTS.HEATMAP_UPDATE, delta);
    }

    this.realtime.emitAll(SOCKET_EVENTS.BUS_TELEMETRY, livePayload);
    if (device.routeId) {
      this.realtime.emitRoute(device.routeId, SOCKET_EVENTS.BUS_TELEMETRY, livePayload);
    }
    this.realtime.emitBus(device.busId, SOCKET_EVENTS.BUS_TELEMETRY, livePayload);
  }

  async ingest(device: AuthenticatedDevice, payload: TelemetryIngestInput): Promise<IngestResult> {
    const nowMs = Date.now();
    const recordedAtDate = this.validateTimestamps(payload.recordedAt, nowMs);
    const recordedAtMs = recordedAtDate.getTime();

    // 1. Fast Redis Deduplication on (deviceId, seq)
    const dedupKey = this.keys.ingestDedup(device.deviceId, payload.seq);
    const dedupAcquired = await this.redis.set(dedupKey, '1', 'EX', 300, 'NX');
    if (!dedupAcquired) {
      return {
        status: 'duplicate_ignored',
        reason: 'seq_already_processed',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
      };
    }

    try {
      const h3Index = this.heatmapService.computeHexIndex(payload.latitude, payload.longitude);

      // Find active IN_PROGRESS trip for this bus
      const activeTrip = await this.prisma.trip.findFirst({
        where: { busId: device.busId, status: 'IN_PROGRESS' },
        orderBy: { startedAt: 'desc' },
        select: { id: true },
      });
      const tripId = activeTrip?.id ?? null;

      // 2. Check existing Redis live timestamp for out-of-order detection
      const liveKey = this.keys.busLive(device.busId);
      const currentLive = await this.redis.hmget(
        liveKey,
        'lastRecordedAt',
        'seq',
        'latitude',
        'longitude',
      );
      const [prevRecordedAtStr, prevSeqStr, prevLatStr, prevLngStr] = currentLive;
      const prevRecordedAtMs = prevRecordedAtStr ? Date.parse(prevRecordedAtStr) : NaN;
      const prevSeq = prevSeqStr ? Number(prevSeqStr) : -1;

      const isOutOfOrder =
        !Number.isNaN(prevRecordedAtMs) &&
        (recordedAtMs < prevRecordedAtMs ||
          (recordedAtMs === prevRecordedAtMs && payload.seq <= prevSeq));

      if (isOutOfOrder) {
        return await this.archiveOutOfOrder(device, tripId, h3Index, payload, recordedAtDate);
      }

      // 3. Evaluate validated segment distance against previous chronological live coordinate
      const distEval = evaluateValidatedSegmentDistance({
        prevLat: prevLatStr ? Number(prevLatStr) : null,
        prevLng: prevLngStr ? Number(prevLngStr) : null,
        prevRecordedAtMs,
        nextLat: payload.latitude,
        nextLng: payload.longitude,
        nextRecordedAtMs: recordedAtMs,
      });

      // 4. Durable DB insert with duplicate backstop BEFORE live promotion
      const insertedId = await this.insertPoint(
        device,
        tripId,
        h3Index,
        payload,
        recordedAtDate,
        distEval,
      );
      if (insertedId === null) {
        return {
          status: 'duplicate_ignored',
          reason: 'timestamp_already_recorded',
          busId: device.busId,
          fleetNumber: device.fleetNumber,
        };
      }

      // 5. Atomic Redis Lua: Live state + 20s TTL + Online Set + H3 Res-8 Counters
      const nowIso = new Date(nowMs).toISOString();
      const recordedIso = recordedAtDate.toISOString();
      const luaResult = await this.promoteLiveState(
        liveKey,
        device,
        tripId,
        h3Index,
        payload,
        recordedIso,
        nowIso,
      );

      if (luaResult[0] === -1) {
        // Concurrent race caught atomically in Lua: mark archived row out-of-order and do not regress live state
        await this.prisma.$executeRaw(Prisma.sql`
          UPDATE telemetry_points
          SET
            is_out_of_order = true,
            raw_meta = COALESCE(raw_meta, '{}'::jsonb) || '{"distanceExcluded":true,"excludeReason":"out_of_order_race"}'::jsonb
          WHERE id = ${insertedId}
        `);
        if (tripId) {
          await this.prisma.trip.update({
            where: { id: tripId },
            data: { pointCount: { increment: 1 } },
          });
        }
        return {
          status: 'out_of_order_archived',
          reason: 'older_than_live_timestamp',
          busId: device.busId,
          fleetNumber: device.fleetNumber,
          h3Index,
        };
      }

      // 6. Update authoritative bus snapshot, device heartbeat, and trip metrics in PostgreSQL
      await this.updateRelationalState(
        device,
        tripId,
        h3Index,
        payload,
        new Date(nowMs),
        distEval.stepDist,
      );

      // 7. Evaluate Overspeed & PostGIS Route Deviation rules (with incident grouping & auto-recovery)
      const alerts = await this.alertEngine.evaluateAndDispatch({
        busId: device.busId,
        fleetNumber: device.fleetNumber,
        routeId: device.routeId,
        routeCode: device.routeCode,
        tripId,
        latitude: payload.latitude,
        longitude: payload.longitude,
        speedKmh: payload.speedKmh,
        maxSpeedKmh: device.maxSpeedKmh,
        deviationThresholdMeters: device.deviationThresholdMeters,
        recordedAt: recordedAtDate,
      });

      // 8. Broadcast Socket.IO events
      await this.publishRealtime(device, tripId, h3Index, payload, recordedIso, nowIso, luaResult);

      return {
        status: 'processed',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
        h3Index,
        connectivity: 'ONLINE',
        alertsTriggered: alerts.length,
        ...(distEval.distanceExcluded ? { distanceExcluded: true } : {}),
      };
    } catch (err) {
      await this.redis.del(dedupKey).catch(() => {});
      throw err;
    }
  }

  async getLiveSnapshot(filters?: {
    routeId?: string;
    status?: 'ONLINE' | 'OFFLINE';
  }): Promise<LiveBusState[]> {
    const buses = await this.prisma.bus.findMany({
      where: {
        operationalStatus: { not: 'RETIRED' },
        ...(filters?.routeId ? { assignedRouteId: filters.routeId } : {}),
      },
      orderBy: { fleetNumber: 'asc' },
      include: {
        assignedRoute: { select: { id: true, code: true, name: true } },
      },
    });

    if (buses.length === 0) return [];

    const onlineSet = new Set(await this.redis.smembers(this.keys.busesOnline()));
    const pipeline = this.redis.pipeline();
    for (const b of buses) {
      pipeline.hgetall(this.keys.busLive(b.id));
    }
    const redisResults = await pipeline.exec();

    const list: LiveBusState[] = [];
    buses.forEach((b, idx) => {
      const raw = (redisResults?.[idx]?.[1] as Record<string, string> | undefined) ?? {};
      const hasRedis = Boolean(raw.busId);
      const status: 'ONLINE' | 'OFFLINE' = onlineSet.has(b.id)
        ? 'ONLINE'
        : hasRedis
          ? (raw.status as 'ONLINE' | 'OFFLINE')
          : b.connectivityStatus;

      if (filters?.status && status !== filters.status) return;

      list.push({
        busId: b.id,
        fleetNumber: b.fleetNumber,
        registrationPlate: b.registrationPlate,
        routeId: b.assignedRouteId,
        routeCode: b.assignedRoute?.code ?? null,
        routeName: b.assignedRoute?.name ?? null,
        tripId: hasRedis && raw.tripId ? raw.tripId : null,
        latitude: hasRedis ? Number(raw.latitude) : (b.lastLatitude ?? 23.0225),
        longitude: hasRedis ? Number(raw.longitude) : (b.lastLongitude ?? 72.5714),
        speedKmh:
          status === 'ONLINE' ? (hasRedis ? Number(raw.speedKmh) : (b.lastSpeedKmh ?? 0)) : 0,
        heading: hasRedis ? Number(raw.heading) : (b.lastHeading ?? 0),
        seq: hasRedis ? Number(raw.seq) : 0,
        h3Index: hasRedis ? raw.h3Index : (b.lastH3Index ?? ''),
        status,
        lastRecordedAt:
          hasRedis && raw.lastRecordedAt ? raw.lastRecordedAt : (b.lastSeenAt?.toISOString() ?? ''),
        lastSeenAt:
          hasRedis && raw.lastSeenAt ? raw.lastSeenAt : (b.lastSeenAt?.toISOString() ?? ''),
        isSimulated: b.isSimulated,
      });
    });

    return list;
  }

  async getOverviewSummary() {
    const [buses, activeTripsCount, openAlerts, routeCounts, h3CellsCount] = await Promise.all([
      this.getLiveSnapshot(),
      this.prisma.trip.count({ where: { status: 'IN_PROGRESS' } }),
      this.prisma.alert.groupBy({
        by: ['type'],
        where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        _count: { _all: true },
      }),
      this.prisma.route.findMany({
        where: { isActive: true },
        orderBy: { code: 'asc' },
        select: {
          id: true,
          code: true,
          name: true,
          colorHex: true,
          maxSpeedKmh: true,
          distanceMeters: true,
        },
      }),
      this.redis.hlen(this.keys.h3Counts()),
    ]);

    const onlineBuses = buses.filter((b) => b.status === 'ONLINE');
    const avgSpeedKmh =
      onlineBuses.length > 0
        ? Number((onlineBuses.reduce((s, b) => s + b.speedKmh, 0) / onlineBuses.length).toFixed(1))
        : 0;

    const alertTotals = {
      totalOpen: 0,
      overspeed: 0,
      routeDeviation: 0,
    };
    for (const g of openAlerts) {
      alertTotals.totalOpen += g._count._all;
      if (g.type === 'OVERSPEED') alertTotals.overspeed = g._count._all;
      if (g.type === 'ROUTE_DEVIATION') alertTotals.routeDeviation = g._count._all;
    }

    const routeSummaries = routeCounts.map((r) => {
      const assigned = buses.filter((b) => b.routeId === r.id);
      const online = assigned.filter((b) => b.status === 'ONLINE');
      return {
        ...r,
        totalBuses: assigned.length,
        onlineBuses: online.length,
        avgSpeedKmh:
          online.length > 0
            ? Number((online.reduce((s, b) => s + b.speedKmh, 0) / online.length).toFixed(1))
            : 0,
      };
    });

    return {
      totalBuses: buses.length,
      onlineBuses: onlineBuses.length,
      offlineBuses: buses.length - onlineBuses.length,
      activeTrips: activeTripsCount,
      avgFleetSpeedKmh: avgSpeedKmh,
      activeH3Cells: h3CellsCount,
      openAlerts: alertTotals,
      routeSummaries,
    };
  }

  /**
   * Queries genuine historical telemetry speed & alert trend buckets from PostgreSQL.
   */
  async getAnalyticsSeries(minutes = 60) {
    const clampedMinutes = Math.max(15, Math.min(360, minutes));
    const bucketSeconds = 300; // 5-minute buckets

    const speedRows = await this.prisma.$queryRaw<
      Array<{ bucket: Date; avg_speed: number; max_speed: number; sample_count: bigint }>
    >(Prisma.sql`
      SELECT
        to_timestamp(floor(extract(epoch from recorded_at) / ${bucketSeconds}) * ${bucketSeconds}) AS bucket,
        ROUND(AVG(speed_kmh)::numeric, 1)::double precision AS avg_speed,
        ROUND(MAX(speed_kmh)::numeric, 1)::double precision AS max_speed,
        COUNT(*) AS sample_count
      FROM telemetry_points
      WHERE recorded_at >= NOW() - (${clampedMinutes} * INTERVAL '1 minute')
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    const alertRows = await this.prisma.$queryRaw<
      Array<{ bucket: Date; overspeed_count: bigint; deviation_count: bigint }>
    >(Prisma.sql`
      SELECT
        to_timestamp(floor(extract(epoch from created_at) / ${bucketSeconds}) * ${bucketSeconds}) AS bucket,
        COUNT(*) FILTER (WHERE type = 'OVERSPEED') AS overspeed_count,
        COUNT(*) FILTER (WHERE type = 'ROUTE_DEVIATION') AS deviation_count
      FROM alerts
      WHERE created_at >= NOW() - (${clampedMinutes} * INTERVAL '1 minute')
      GROUP BY 1
      ORDER BY 1 ASC
    `);

    const alertMap = new Map(
      alertRows.map((a) => [
        a.bucket.toISOString(),
        {
          overspeed: Number(a.overspeed_count),
          deviation: Number(a.deviation_count),
        },
      ]),
    );

    const series = speedRows.map((s) => {
      const iso = s.bucket.toISOString();
      const al = alertMap.get(iso) ?? { overspeed: 0, deviation: 0 };
      return {
        bucket: iso,
        avgSpeedKmh: Number(s.avg_speed),
        maxSpeedKmh: Number(s.max_speed),
        sampleCount: Number(s.sample_count),
        overspeedAlerts: al.overspeed,
        deviationAlerts: al.deviation,
      };
    });

    return {
      windowMinutes: clampedMinutes,
      bucketSeconds,
      series,
    };
  }
}
