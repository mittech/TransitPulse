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
import { logger } from '../../config/logger.js';
import { ValidationError } from '../../common/errors.js';
import type { AuthenticatedDevice } from '../../common/middleware/auth.js';
import type { LuaScriptRunner, RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';
import type { HeatmapService } from '../heatmap/heatmap.service.js';
import type { AlertEngineService } from '../alerts/alert-engine.service.js';
import { H3_PRIMARY_RESOLUTION } from '../heatmap/heatmap.service.js';

export interface IngestResult {
  status:
    'processed' | 'duplicate_ignored' | 'out_of_order_archived' | 'persisted_pending_recovery';
  reason?: string;
  busId: string;
  fleetNumber: string;
  h3Index?: string;
  connectivity?: 'ONLINE' | 'OFFLINE';
  alertsTriggered?: number;
  distanceExcluded?: boolean;
  outboxId?: string;
  recoveredFromOutbox?: boolean;
}

interface OutboxPayload {
  device: AuthenticatedDevice;
  telemetry: TelemetryIngestInput;
  recordedIso: string;
  nowIso: string;
  stepDist: number;
  distanceExcluded: boolean;
}

interface OutboxRowRecord {
  id: bigint;
  telemetry_point_id: bigint;
  bus_id: string;
  device_id: string;
  trip_id: string | null;
  h3_res8: string;
  payload: OutboxPayload;
  attempts: number;
  status?: string;
}

export interface OutboxStats {
  pending: number;
  processing: number;
  processed: number;
  failed: number;
  oldestPendingAgeSeconds: number | null;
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

  private async readPreviousLiveContext(
    busId: string,
    liveKey: string,
  ): Promise<{
    prevRecordedAtMs: number;
    prevSeq: number;
    prevLat: number | null;
    prevLng: number | null;
  }> {
    try {
      const currentLive = await this.redis.hmget(
        liveKey,
        'lastRecordedAt',
        'seq',
        'latitude',
        'longitude',
      );
      const [prevRecordedAtStr, prevSeqStr, prevLatStr, prevLngStr] = currentLive;
      return {
        prevRecordedAtMs: prevRecordedAtStr ? Date.parse(prevRecordedAtStr) : NaN,
        prevSeq: prevSeqStr ? Number(prevSeqStr) : -1,
        prevLat: prevLatStr ? Number(prevLatStr) : null,
        prevLng: prevLngStr ? Number(prevLngStr) : null,
      };
    } catch (err) {
      logger.warn(
        { err, busId },
        'Redis live read failed during ingest; falling back to PostgreSQL latest point',
      );
      const latest = await this.prisma.telemetryPoint.findFirst({
        where: { busId, isOutOfOrder: false },
        orderBy: { recordedAt: 'desc' },
        select: { recordedAt: true, seq: true, latitude: true, longitude: true },
      });
      if (!latest) {
        return { prevRecordedAtMs: NaN, prevSeq: -1, prevLat: null, prevLng: null };
      }
      return {
        prevRecordedAtMs: latest.recordedAt.getTime(),
        prevSeq: Number(latest.seq),
        prevLat: latest.latitude,
        prevLng: latest.longitude,
      };
    }
  }

  private async insertPointWithOutbox(
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    recordedAtDate: Date,
    recordedIso: string,
    nowIso: string,
    distEval: StepDistanceEvaluation,
  ): Promise<{ pointId: bigint; outboxId: bigint } | null> {
    const outboxPayload: OutboxPayload = {
      device,
      telemetry: payload,
      recordedIso,
      nowIso,
      stepDist: distEval.stepDist,
      distanceExcluded: distEval.distanceExcluded,
    };

    const inserted = await this.prisma.$queryRaw<{ point_id: bigint; outbox_id: bigint }[]>(
      Prisma.sql`
        WITH ins_pt AS (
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
          RETURNING id, bus_id, device_id, trip_id, h3_res8
        ),
        ins_outbox AS (
          INSERT INTO telemetry_outbox (
            telemetry_point_id, bus_id, device_id, trip_id, h3_res8,
            payload, status, attempts, next_attempt_at
          )
          SELECT
            id, bus_id, device_id, trip_id, h3_res8,
            ${JSON.stringify(outboxPayload)}::jsonb,
            'PROCESSING'::"OutboxStatus",
            0,
            CURRENT_TIMESTAMP
          FROM ins_pt
          RETURNING id, telemetry_point_id
        )
        SELECT ins_outbox.telemetry_point_id AS point_id, ins_outbox.id AS outbox_id
        FROM ins_outbox
      `,
    );

    if (inserted.length === 0) return null;
    return { pointId: inserted[0].point_id, outboxId: inserted[0].outbox_id };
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

  private async updateRelationalAndMarkOutboxProcessed(
    outboxId: bigint,
    device: AuthenticatedDevice,
    tripId: string | null,
    h3Index: string,
    payload: TelemetryIngestInput,
    nowDate: Date,
    stepDist: number,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
        UPDATE telemetry_outbox
        SET
          status = 'PROCESSED'::"OutboxStatus",
          processed_at = CURRENT_TIMESTAMP,
          last_error = NULL,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${outboxId} AND status <> 'PROCESSED'::"OutboxStatus"
        RETURNING id
      `);

      if (claimed.length === 0) {
        return false;
      }

      await Promise.all([
        tx.bus.update({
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
        tx.gpsDevice.update({
          where: { id: device.deviceId },
          data: { lastHeartbeatAt: nowDate },
        }),
        ...(tripId
          ? [
              tx.$executeRaw(Prisma.sql`
                UPDATE trips
                SET
                  point_count = point_count + 1,
                  distance_meters = distance_meters + ${stepDist},
                  max_speed_kmh = GREATEST(max_speed_kmh, ${payload.speedKmh}),
                  updated_at = CURRENT_TIMESTAMP
                WHERE id = ${tripId}::uuid
              `),
            ]
          : []),
      ]);

      return true;
    });
  }

  private async markOutboxOutOfOrderRace(
    outboxId: bigint,
    pointId: bigint,
    tripId: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
        UPDATE telemetry_outbox
        SET
          status = 'PROCESSED'::"OutboxStatus",
          processed_at = CURRENT_TIMESTAMP,
          last_error = NULL,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${outboxId} AND status <> 'PROCESSED'::"OutboxStatus"
        RETURNING id
      `);
      if (claimed.length === 0) return;

      await tx.$executeRaw(Prisma.sql`
        UPDATE telemetry_points
        SET
          is_out_of_order = true,
          raw_meta = COALESCE(raw_meta, '{}'::jsonb) || '{"distanceExcluded":true,"excludeReason":"out_of_order_race"}'::jsonb
        WHERE id = ${pointId}
      `);
      if (tripId) {
        await tx.trip.update({
          where: { id: tripId },
          data: { pointCount: { increment: 1 } },
        });
      }
    });
  }

  private async scheduleOutboxRetry(
    outboxId: bigint,
    busId: string,
    currentAttempts: number,
    err: unknown,
  ): Promise<{ nextAttempts: number; failed: boolean }> {
    const env = getEnv();
    const nextAttempts = currentAttempts + 1;
    const failed = nextAttempts >= env.OUTBOX_MAX_ATTEMPTS;
    const backoffMs = Math.min(60_000, 1000 * 2 ** Math.min(currentAttempts, 6));
    const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 1000);

    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE telemetry_outbox
      SET
        status = ${failed ? 'FAILED' : 'PENDING'}::"OutboxStatus",
        attempts = ${nextAttempts},
        next_attempt_at = CURRENT_TIMESTAMP + (${backoffMs} * INTERVAL '1 millisecond'),
        last_error = ${errMsg},
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${outboxId} AND status <> 'PROCESSED'::"OutboxStatus"
    `);

    logger.error(
      {
        err,
        outboxId: outboxId.toString(),
        busId,
        attempts: nextAttempts,
        maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
        backoffMs: failed ? null : backoffMs,
        status: failed ? 'FAILED' : 'PENDING',
      },
      failed
        ? 'Telemetry outbox entry exceeded max retry attempts and transitioned to FAILED'
        : 'Telemetry Redis/downstream processing failed; scheduled outbox exponential backoff retry',
    );

    return { nextAttempts, failed };
  }

  private async executeOutboxPipeline(params: {
    outboxId: bigint;
    pointId: bigint;
    device: AuthenticatedDevice;
    tripId: string | null;
    h3Index: string;
    payload: TelemetryIngestInput;
    recordedIso: string;
    nowIso: string;
    nowDate: Date;
    stepDist: number;
    distanceExcluded: boolean;
    recoveredFromOutbox?: boolean;
  }): Promise<IngestResult> {
    const liveKey = this.keys.busLive(params.device.busId);
    const luaResult = await this.promoteLiveState(
      liveKey,
      params.device,
      params.tripId,
      params.h3Index,
      params.payload,
      params.recordedIso,
      params.nowIso,
    );

    if (luaResult[0] === -1) {
      // Check whether this exact event ALREADY promoted Redis prior to a crash vs lost a race to a newer ping
      const stored = await this.redis.hmget(liveKey, 'lastRecordedAt', 'seq');
      const alreadyPromotedSelf =
        stored[0] === params.recordedIso && Number(stored[1]) === params.payload.seq;

      if (!alreadyPromotedSelf) {
        await this.markOutboxOutOfOrderRace(params.outboxId, params.pointId, params.tripId);
        return {
          status: 'out_of_order_archived',
          reason: 'older_than_live_timestamp',
          busId: params.device.busId,
          fleetNumber: params.device.fleetNumber,
          h3Index: params.h3Index,
        };
      }
    }

    const applied = await this.updateRelationalAndMarkOutboxProcessed(
      params.outboxId,
      params.device,
      params.tripId,
      params.h3Index,
      params.payload,
      params.nowDate,
      params.stepDist,
    );

    if (!applied) {
      return {
        status: 'duplicate_ignored',
        reason: 'already_processed',
        busId: params.device.busId,
        fleetNumber: params.device.fleetNumber,
      };
    }

    const recordedAtDate = new Date(params.recordedIso);
    let alertsTriggered = 0;
    try {
      const alerts = await this.alertEngine.evaluateAndDispatch({
        busId: params.device.busId,
        fleetNumber: params.device.fleetNumber,
        routeId: params.device.routeId,
        routeCode: params.device.routeCode,
        tripId: params.tripId,
        latitude: params.payload.latitude,
        longitude: params.payload.longitude,
        speedKmh: params.payload.speedKmh,
        maxSpeedKmh: params.device.maxSpeedKmh,
        deviationThresholdMeters: params.device.deviationThresholdMeters,
        recordedAt: recordedAtDate,
      });
      alertsTriggered = alerts.length;
    } catch (alertErr) {
      logger.warn(
        { err: alertErr, busId: params.device.busId, outboxId: params.outboxId.toString() },
        'Alert evaluation failed after telemetry outbox completion',
      );
    }

    if (luaResult[0] !== -1) {
      try {
        await this.publishRealtime(
          params.device,
          params.tripId,
          params.h3Index,
          params.payload,
          params.recordedIso,
          params.nowIso,
          luaResult,
        );
      } catch (rtErr) {
        logger.warn(
          { err: rtErr, busId: params.device.busId, outboxId: params.outboxId.toString() },
          'Realtime broadcast failed after telemetry outbox completion',
        );
      }
    }

    return {
      status: 'processed',
      busId: params.device.busId,
      fleetNumber: params.device.fleetNumber,
      h3Index: params.h3Index,
      connectivity: 'ONLINE',
      alertsTriggered,
      ...(params.distanceExcluded ? { distanceExcluded: true } : {}),
      ...(params.recoveredFromOutbox ? { recoveredFromOutbox: true } : {}),
    };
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

  private async handleExistingPointOnDuplicate(
    device: AuthenticatedDevice,
    recordedAtDate: Date,
    dedupKey: string,
  ): Promise<IngestResult> {
    const existing = await this.prisma.$queryRaw<
      Array<OutboxRowRecord & { is_out_of_order: boolean }>
    >(Prisma.sql`
      SELECT
        o.id,
        o.telemetry_point_id,
        o.bus_id,
        o.device_id,
        o.trip_id,
        o.h3_res8,
        o.payload,
        o.attempts,
        o.status::text AS status,
        pt.is_out_of_order
      FROM telemetry_points pt
      LEFT JOIN telemetry_outbox o ON o.telemetry_point_id = pt.id
      WHERE pt.device_id = ${device.deviceId}::uuid
        AND pt.recorded_at = ${recordedAtDate}
      LIMIT 1
    `);

    const row = existing[0];
    if (!row || !row.id || row.status === 'PROCESSED' || row.is_out_of_order) {
      return {
        status: 'duplicate_ignored',
        reason: 'timestamp_already_recorded',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
      };
    }

    // Telemetry was durably persisted in PostgreSQL, but Redis/downstream processing failed previously.
    const claimed = await this.prisma.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      UPDATE telemetry_outbox
      SET status = 'PROCESSING'::"OutboxStatus", updated_at = CURRENT_TIMESTAMP
      WHERE id = ${row.id} AND status <> 'PROCESSED'::"OutboxStatus"
      RETURNING id
    `);

    if (claimed.length === 0) {
      return {
        status: 'duplicate_ignored',
        reason: 'timestamp_already_recorded',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
      };
    }

    const outboxPayload = row.payload;
    try {
      const recovered = await this.executeOutboxPipeline({
        outboxId: row.id,
        pointId: row.telemetry_point_id,
        device: outboxPayload.device ?? device,
        tripId: row.trip_id,
        h3Index: row.h3_res8,
        payload: outboxPayload.telemetry,
        recordedIso: outboxPayload.recordedIso,
        nowIso: new Date().toISOString(),
        nowDate: new Date(),
        stepDist: Number(outboxPayload.stepDist ?? 0),
        distanceExcluded: Boolean(outboxPayload.distanceExcluded),
        recoveredFromOutbox: true,
      });
      return recovered;
    } catch (err) {
      await this.scheduleOutboxRetry(row.id, device.busId, row.attempts ?? 0, err);
      await this.redis.del(dedupKey).catch(() => {});
      return {
        status: 'persisted_pending_recovery',
        reason: 'redis_processing_deferred_to_outbox',
        busId: device.busId,
        fleetNumber: device.fleetNumber,
        h3Index: row.h3_res8,
        outboxId: row.id.toString(),
      };
    }
  }

  async processPendingOutboxBatch(): Promise<{
    claimed: number;
    processed: number;
    retried: number;
    failed: number;
  }> {
    const env = getEnv();
    const dueRows = await this.prisma.$queryRaw<OutboxRowRecord[]>(Prisma.sql`
      WITH due AS (
        SELECT id
        FROM telemetry_outbox
        WHERE
          (status = 'PENDING'::"OutboxStatus" AND next_attempt_at <= CURRENT_TIMESTAMP)
          OR (status = 'PROCESSING'::"OutboxStatus" AND updated_at <= CURRENT_TIMESTAMP - INTERVAL '30 seconds')
        ORDER BY created_at ASC
        LIMIT ${env.OUTBOX_BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE telemetry_outbox o
      SET
        status = 'PROCESSING'::"OutboxStatus",
        updated_at = CURRENT_TIMESTAMP
      FROM due
      WHERE o.id = due.id
      RETURNING o.id, o.telemetry_point_id, o.bus_id, o.device_id, o.trip_id, o.h3_res8, o.payload, o.attempts
    `);

    let processed = 0;
    let retried = 0;
    let failed = 0;

    for (const row of dueRows) {
      const p = row.payload;
      try {
        await this.executeOutboxPipeline({
          outboxId: row.id,
          pointId: row.telemetry_point_id,
          device: p.device,
          tripId: row.trip_id,
          h3Index: row.h3_res8,
          payload: p.telemetry,
          recordedIso: p.recordedIso,
          nowIso: new Date().toISOString(),
          nowDate: new Date(),
          stepDist: Number(p.stepDist ?? 0),
          distanceExcluded: Boolean(p.distanceExcluded),
          recoveredFromOutbox: true,
        });
        processed += 1;
      } catch (err) {
        const outcome = await this.scheduleOutboxRetry(row.id, row.bus_id, row.attempts, err);
        if (outcome.failed) {
          failed += 1;
        } else {
          retried += 1;
        }
      }
    }

    return { claimed: dueRows.length, processed, retried, failed };
  }

  async getOutboxStats(): Promise<OutboxStats> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        status: string;
        cnt: bigint;
        oldest_pending_age_sec: number | null;
      }>
    >(Prisma.sql`
      SELECT
        status::text AS status,
        COUNT(*) AS cnt,
        EXTRACT(
          EPOCH FROM (
            CURRENT_TIMESTAMP -
            MIN(created_at) FILTER (WHERE status IN ('PENDING'::"OutboxStatus", 'PROCESSING'::"OutboxStatus"))
          )
        )::double precision AS oldest_pending_age_sec
      FROM telemetry_outbox
      GROUP BY status
    `);

    const stats: OutboxStats = {
      pending: 0,
      processing: 0,
      processed: 0,
      failed: 0,
      oldestPendingAgeSeconds: null,
    };

    for (const r of rows) {
      const count = Number(r.cnt);
      if (r.status === 'PENDING') stats.pending = count;
      else if (r.status === 'PROCESSING') stats.processing = count;
      else if (r.status === 'PROCESSED') stats.processed = count;
      else if (r.status === 'FAILED') stats.failed = count;

      if (r.oldest_pending_age_sec !== null && Number.isFinite(r.oldest_pending_age_sec)) {
        const rounded = Math.max(0, Math.round(r.oldest_pending_age_sec));
        stats.oldestPendingAgeSeconds =
          stats.oldestPendingAgeSeconds === null
            ? rounded
            : Math.max(stats.oldestPendingAgeSeconds, rounded);
      }
    }

    return stats;
  }

  async ingest(device: AuthenticatedDevice, payload: TelemetryIngestInput): Promise<IngestResult> {
    const nowMs = Date.now();
    const recordedAtDate = this.validateTimestamps(payload.recordedAt, nowMs);
    const recordedAtMs = recordedAtDate.getTime();

    // 1. Fast Redis Deduplication on (deviceId, seq), failing open to PostgreSQL UNIQUE guard if Redis is down
    const dedupKey = this.keys.ingestDedup(device.deviceId, payload.seq);
    let dedupAcquired: string | null = 'SKIPPED_REDIS_UNAVAILABLE';
    try {
      dedupAcquired = await this.redis.set(dedupKey, '1', 'EX', 300, 'NX');
    } catch (err) {
      logger.warn(
        { err, deviceId: device.deviceId, seq: payload.seq },
        'Redis dedup check failed; falling back to PostgreSQL duplicate constraint',
      );
    }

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

      // 2. Check existing Redis live timestamp (or PG fallback) for out-of-order detection
      const liveKey = this.keys.busLive(device.busId);
      const prevCtx = await this.readPreviousLiveContext(device.busId, liveKey);

      const isOutOfOrder =
        !Number.isNaN(prevCtx.prevRecordedAtMs) &&
        (recordedAtMs < prevCtx.prevRecordedAtMs ||
          (recordedAtMs === prevCtx.prevRecordedAtMs && payload.seq <= prevCtx.prevSeq));

      if (isOutOfOrder) {
        return await this.archiveOutOfOrder(device, tripId, h3Index, payload, recordedAtDate);
      }

      // 3. Evaluate validated segment distance against previous chronological live coordinate
      const distEval = evaluateValidatedSegmentDistance({
        prevLat: prevCtx.prevLat,
        prevLng: prevCtx.prevLng,
        prevRecordedAtMs: prevCtx.prevRecordedAtMs,
        nextLat: payload.latitude,
        nextLng: payload.longitude,
        nextRecordedAtMs: recordedAtMs,
      });

      const nowDate = new Date(nowMs);
      const nowIso = nowDate.toISOString();
      const recordedIso = recordedAtDate.toISOString();

      // 4. Atomic PostgreSQL CTE: persist telemetry_points + telemetry_outbox BEFORE Redis promotion
      const inserted = await this.insertPointWithOutbox(
        device,
        tripId,
        h3Index,
        payload,
        recordedAtDate,
        recordedIso,
        nowIso,
        distEval,
      );

      if (!inserted) {
        return await this.handleExistingPointOnDuplicate(device, recordedAtDate, dedupKey);
      }

      // 5. Execute Redis Lua live promotion, atomic PG relational/outbox commit, alerts & Socket.IO
      try {
        return await this.executeOutboxPipeline({
          outboxId: inserted.outboxId,
          pointId: inserted.pointId,
          device,
          tripId,
          h3Index,
          payload,
          recordedIso,
          nowIso,
          nowDate,
          stepDist: distEval.stepDist,
          distanceExcluded: distEval.distanceExcluded,
        });
      } catch (downstreamErr) {
        await this.scheduleOutboxRetry(inserted.outboxId, device.busId, 0, downstreamErr);
        await this.redis.del(dedupKey).catch(() => {});
        return {
          status: 'persisted_pending_recovery',
          reason: 'redis_processing_deferred_to_outbox',
          busId: device.busId,
          fleetNumber: device.fleetNumber,
          h3Index,
          outboxId: inserted.outboxId.toString(),
        };
      }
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

    let onlineSet = new Set<string>();
    let redisResults: Array<[Error | null, unknown]> | null = null;
    try {
      onlineSet = new Set(await this.redis.smembers(this.keys.busesOnline()));
      const pipeline = this.redis.pipeline();
      for (const b of buses) {
        pipeline.hgetall(this.keys.busLive(b.id));
      }
      redisResults = await pipeline.exec();
    } catch (err) {
      logger.warn({ err }, 'Redis snapshot read failed; falling back to PostgreSQL bus state');
    }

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
      this.redis.hlen(this.keys.h3Counts()).catch(() => 0),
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
