import { Prisma, type PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import {
  SOCKET_EVENTS,
  type AlertSeverity,
  type AlertType,
  type RealtimeAlertEvent,
} from '@transitpulse/shared';
import { getEnv } from '../../config/env.js';
import type { RedisKeys } from '../../infrastructure/redis.js';
import type { RealtimePublisher } from '../../infrastructure/realtime.js';

export interface TelemetryAlertContext {
  busId: string;
  fleetNumber: string;
  routeId: string | null;
  routeCode: string | null;
  tripId: string | null;
  latitude: number;
  longitude: number;
  speedKmh: number;
  maxSpeedKmh: number;
  deviationThresholdMeters: number;
  recordedAt?: Date;
}

export interface AlertRuleCandidate {
  type: AlertType;
  severity: AlertSeverity;
  measuredValue: number;
  thresholdValue: number;
  message: string;
}

export interface IAlertRule {
  readonly type: AlertType;
  evaluate(ctx: TelemetryAlertContext): Promise<AlertRuleCandidate | null>;
}

export class OverspeedAlertRule implements IAlertRule {
  readonly type: AlertType = 'OVERSPEED';

  async evaluate(ctx: TelemetryAlertContext): Promise<AlertRuleCandidate | null> {
    if (ctx.speedKmh <= ctx.maxSpeedKmh) return null;
    const excess = ctx.speedKmh - ctx.maxSpeedKmh;
    const severity: AlertSeverity = excess > 15 ? 'CRITICAL' : 'WARNING';
    return {
      type: 'OVERSPEED',
      severity,
      measuredValue: Number(ctx.speedKmh.toFixed(1)),
      thresholdValue: ctx.maxSpeedKmh,
      message: `${ctx.fleetNumber} exceeded speed limit (${ctx.speedKmh.toFixed(1)} km/h > ${ctx.maxSpeedKmh} km/h)`,
    };
  }
}

export class RouteDeviationAlertRule implements IAlertRule {
  readonly type: AlertType = 'ROUTE_DEVIATION';

  constructor(private readonly prisma: PrismaClient) {}

  async evaluate(ctx: TelemetryAlertContext): Promise<AlertRuleCandidate | null> {
    if (!ctx.routeId) return null;

    const rows = await this.prisma.$queryRaw<{ distance_meters: number }[]>(Prisma.sql`
      SELECT ST_Distance(
        ST_SetSRID(ST_MakePoint(${ctx.longitude}::double precision, ${ctx.latitude}::double precision), 4326)::geography,
        r.geom::geography
      ) AS distance_meters
      FROM routes r
      WHERE r.id = ${ctx.routeId}::uuid
    `);

    if (rows.length === 0) return null;
    const distanceMeters = Number(rows[0].distance_meters);
    if (distanceMeters <= ctx.deviationThresholdMeters) return null;

    const severity: AlertSeverity = distanceMeters > 400 ? 'CRITICAL' : 'WARNING';
    return {
      type: 'ROUTE_DEVIATION',
      severity,
      measuredValue: Math.round(distanceMeters),
      thresholdValue: ctx.deviationThresholdMeters,
      message: `${ctx.fleetNumber} deviated ${Math.round(distanceMeters)}m from route ${ctx.routeCode || ''} (limit ${ctx.deviationThresholdMeters}m)`,
    };
  }
}

const ALERT_ACTIVE_TTL_SECONDS = 24 * 60 * 60;

export class AlertEngineService {
  private readonly rules: IAlertRule[];

  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly keys: RedisKeys,
    private readonly realtime: RealtimePublisher,
    rules?: IAlertRule[],
  ) {
    this.rules = rules ?? [new OverspeedAlertRule(), new RouteDeviationAlertRule(prisma)];
  }

  private recoveryKey(busId: string, type: AlertType): string {
    return `${this.keys.alertCooldown(busId, type)}:recovery`;
  }

  /** Rebuilds Redis active-incident markers from durable DB state on startup. */
  async syncActiveMarkersFromDb(): Promise<number> {
    const active = await this.prisma.alert.findMany({
      where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      select: { busId: true, type: true },
      distinct: ['busId', 'type'],
    });
    if (active.length === 0) return 0;

    const pipeline = this.redis.pipeline();
    for (const item of active) {
      pipeline.set(
        this.keys.alertActive(item.busId, item.type),
        '1',
        'EX',
        ALERT_ACTIVE_TTL_SECONDS,
      );
    }
    await pipeline.exec();
    return active.length;
  }

  async evaluateAndDispatch(ctx: TelemetryAlertContext): Promise<RealtimeAlertEvent[]> {
    const cooldownSeconds = getEnv().ALERT_COOLDOWN_SECONDS;
    const observedAt = ctx.recordedAt ?? new Date();
    const triggered: RealtimeAlertEvent[] = [];

    for (const rule of this.rules) {
      const candidate = await rule.evaluate(ctx);

      if (!candidate) {
        const activeKey = this.keys.alertActive(ctx.busId, rule.type);
        const hasActiveMarker = await this.redis.exists(activeKey);
        if (!hasActiveMarker) {
          continue;
        }

        // Compliant reading -> check hysteresis auto-recovery (2 consecutive compliant pings)
        const activeIncident = await this.prisma.alert.findFirst({
          where: {
            busId: ctx.busId,
            type: rule.type,
            status: { in: ['OPEN', 'ACKNOWLEDGED'] },
          },
          orderBy: { lastSeenAt: 'desc' },
          select: { id: true, occurrenceCount: true, firstSeenAt: true },
        });

        if (!activeIncident) {
          await this.redis.del(activeKey, this.recoveryKey(ctx.busId, rule.type));
          continue;
        }

        await this.redis.expire(activeKey, ALERT_ACTIVE_TTL_SECONDS);

        const recKey = this.recoveryKey(ctx.busId, rule.type);
        const streak = await this.redis.incr(recKey);
        await this.redis.expire(recKey, 120);

        if (streak >= 2) {
          await this.redis.del(recKey, activeKey);
          const resolved = await this.prisma.alert.update({
            where: { id: activeIncident.id },
            data: {
              status: 'RESOLVED',
              autoResolved: true,
              resolvedAt: new Date(),
              lastSeenAt: observedAt,
              resolutionNote: 'Auto-recovered: vehicle returned within threshold',
            },
          });
          this.realtime.emitAll(SOCKET_EVENTS.ALERT_UPDATED, {
            id: resolved.id,
            status: resolved.status,
            autoResolved: resolved.autoResolved,
            occurrenceCount: resolved.occurrenceCount,
            lastSeenAt: resolved.lastSeenAt.toISOString(),
            acknowledgedAt: resolved.acknowledgedAt?.toISOString() ?? null,
            resolvedAt: resolved.resolvedAt?.toISOString() ?? null,
          });
        }
        continue;
      }

      // Violation occurred -> clear any recovery streak
      await this.redis.del(this.recoveryKey(ctx.busId, candidate.type));

      // Check for an existing active incident of the same (busId, type) to prevent alert flooding
      const existingActive = await this.prisma.alert.findFirst({
        where: {
          busId: ctx.busId,
          type: candidate.type,
          status: { in: ['OPEN', 'ACKNOWLEDGED'] },
        },
        orderBy: { lastSeenAt: 'desc' },
      });

      if (existingActive) {
        await this.redis.set(
          this.keys.alertActive(ctx.busId, candidate.type),
          '1',
          'EX',
          ALERT_ACTIVE_TTL_SECONDS,
        );
        const nextSeverity: AlertSeverity =
          existingActive.severity === 'CRITICAL' || candidate.severity === 'CRITICAL'
            ? 'CRITICAL'
            : 'WARNING';
        const nextMeasured = Math.max(existingActive.measuredValue, candidate.measuredValue);

        const updated = await this.prisma.$queryRaw<
          Array<{
            id: string;
            occurrence_count: number;
            first_seen_at: Date;
            last_seen_at: Date;
            created_at: Date;
          }>
        >(Prisma.sql`
          UPDATE alerts
          SET
            occurrence_count = occurrence_count + 1,
            last_seen_at = ${observedAt},
            measured_value = ${nextMeasured},
            severity = ${nextSeverity}::"AlertSeverity",
            latitude = ${ctx.latitude},
            longitude = ${ctx.longitude},
            location = ST_SetSRID(ST_MakePoint(${ctx.longitude}::double precision, ${ctx.latitude}::double precision), 4326),
            message = ${candidate.message}
          WHERE id = ${existingActive.id}::uuid
          RETURNING id, occurrence_count, first_seen_at, last_seen_at, created_at
        `);

        // Emit throttled update or immediate escalation
        const cooldownKey = this.keys.alertCooldown(ctx.busId, candidate.type);
        const escalated = existingActive.severity !== nextSeverity;
        const canNotify =
          escalated || Boolean(await this.redis.set(cooldownKey, '1', 'EX', cooldownSeconds, 'NX'));

        if (canNotify && updated[0]) {
          this.realtime.emitAll(SOCKET_EVENTS.ALERT_UPDATED, {
            id: updated[0].id,
            status: existingActive.status,
            severity: nextSeverity,
            measuredValue: nextMeasured,
            occurrenceCount: updated[0].occurrence_count,
            lastSeenAt: updated[0].last_seen_at.toISOString(),
            message: candidate.message,
            acknowledgedAt: existingActive.acknowledgedAt?.toISOString() ?? null,
            resolvedAt: null,
          });
        }
        continue;
      }

      // New incident -> check cooldown only if a prior incident recently resolved to avoid flap
      const cooldownKey = this.keys.alertCooldown(ctx.busId, candidate.type);
      const acquired = await this.redis.set(cooldownKey, '1', 'EX', cooldownSeconds, 'NX');
      if (!acquired) {
        continue;
      }

      const inserted = await this.prisma.$queryRaw<
        Array<{ id: string; created_at: Date; first_seen_at: Date; last_seen_at: Date }>
      >(Prisma.sql`
        INSERT INTO alerts (
          bus_id, route_id, trip_id, type, severity, status,
          measured_value, threshold_value, occurrence_count, first_seen_at, last_seen_at,
          auto_resolved, latitude, longitude, location, message
        )
        VALUES (
          ${ctx.busId}::uuid,
          ${ctx.routeId}::uuid,
          ${ctx.tripId}::uuid,
          ${candidate.type}::"AlertType",
          ${candidate.severity}::"AlertSeverity",
          'OPEN'::"AlertStatus",
          ${candidate.measuredValue},
          ${candidate.thresholdValue},
          1,
          ${observedAt},
          ${observedAt},
          false,
          ${ctx.latitude},
          ${ctx.longitude},
          ST_SetSRID(ST_MakePoint(${ctx.longitude}::double precision, ${ctx.latitude}::double precision), 4326),
          ${candidate.message}
        )
        RETURNING id, created_at, first_seen_at, last_seen_at
      `);

      await this.redis.set(
        this.keys.alertActive(ctx.busId, candidate.type),
        '1',
        'EX',
        ALERT_ACTIVE_TTL_SECONDS,
      );

      if (ctx.tripId) {
        await this.prisma.trip.update({
          where: { id: ctx.tripId },
          data: { alertCount: { increment: 1 } },
        });
      }

      const alertEvent: RealtimeAlertEvent = {
        id: inserted[0].id,
        busId: ctx.busId,
        fleetNumber: ctx.fleetNumber,
        routeId: ctx.routeId,
        routeCode: ctx.routeCode,
        tripId: ctx.tripId,
        type: candidate.type,
        severity: candidate.severity,
        status: 'OPEN',
        measuredValue: candidate.measuredValue,
        thresholdValue: candidate.thresholdValue,
        occurrenceCount: 1,
        firstSeenAt: inserted[0].first_seen_at.toISOString(),
        lastSeenAt: inserted[0].last_seen_at.toISOString(),
        autoResolved: false,
        latitude: ctx.latitude,
        longitude: ctx.longitude,
        message: candidate.message,
        createdAt: inserted[0].created_at.toISOString(),
      };

      this.realtime.emitAll(SOCKET_EVENTS.ALERT_CREATED, alertEvent);
      triggered.push(alertEvent);
    }

    return triggered;
  }
}
