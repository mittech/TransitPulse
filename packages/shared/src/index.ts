import { z } from 'zod';

export const UserRoleSchema = z.enum(['ADMIN', 'OPERATOR', 'VIEWER']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const BusOperationalStatusSchema = z.enum(['ACTIVE', 'MAINTENANCE', 'RETIRED']);
export type BusOperationalStatus = z.infer<typeof BusOperationalStatusSchema>;

export const ConnectivityStatusSchema = z.enum(['ONLINE', 'OFFLINE']);
export type ConnectivityStatus = z.infer<typeof ConnectivityStatusSchema>;

export const DeviceStatusSchema = z.enum(['ACTIVE', 'SUSPENDED', 'REVOKED']);
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const TripStatusSchema = z.enum(['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
export type TripStatus = z.infer<typeof TripStatusSchema>;

export const AlertTypeSchema = z.enum(['OVERSPEED', 'ROUTE_DEVIATION']);
export type AlertType = z.infer<typeof AlertTypeSchema>;

export const AlertSeveritySchema = z.enum(['WARNING', 'CRITICAL']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertStatusSchema = z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']);
export type AlertStatus = z.infer<typeof AlertStatusSchema>;

function hasUnsafeHtmlOrControl(val: string): boolean {
  for (let i = 0; i < val.length; i++) {
    const code = val.charCodeAt(i);
    if (code < 0x20 || code === 0x3c || code === 0x3e) return true;
  }
  return false;
}

/** Rejects raw angle brackets and control chars in identifiers/labels to mitigate stored XSS. */
export function safePlainText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine(
      (val) => !hasUnsafeHtmlOrControl(val),
      'Angle brackets and control characters are not allowed',
    );
}

export const TelemetryIngestSchema = z
  .object({
    recordedAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    speedKmh: z.number().finite().min(0).max(180),
    heading: z.number().finite().min(0).max(360),
    accuracyMeters: z.number().finite().min(0).max(5000).optional(),
    ignition: z.boolean().optional(),
  })
  .strict();

export type TelemetryIngestInput = z.infer<typeof TelemetryIngestSchema>;

export interface LiveBusState {
  busId: string;
  fleetNumber: string;
  registrationPlate: string;
  routeId: string | null;
  routeCode: string | null;
  routeName: string | null;
  tripId: string | null;
  latitude: number;
  longitude: number;
  speedKmh: number;
  heading: number;
  seq: number;
  h3Index: string;
  status: ConnectivityStatus;
  lastRecordedAt: string;
  lastSeenAt: string;
  isSimulated: boolean;
}

export interface HeatmapCell {
  h3Index: string;
  busCount: number;
  center: [number, number];
  boundary: [number, number][];
}

export interface HeatmapSnapshot {
  resolution: number;
  totalOnlineBuses: number;
  cells: HeatmapCell[];
}

export interface RealtimeAlertEvent {
  id: string;
  busId: string;
  fleetNumber: string;
  routeId: string | null;
  routeCode: string | null;
  tripId: string | null;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  measuredValue: number;
  thresholdValue: number;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  autoResolved: boolean;
  latitude: number;
  longitude: number;
  message: string;
  createdAt: string;
}

export interface HeatmapDeltaEvent {
  resolution: number;
  updatedCells: HeatmapCell[];
  removedCells: string[];
  totalOnlineBuses?: number;
}

export const SOCKET_NAMESPACE = '/realtime';

export const SOCKET_EVENTS = {
  BUS_TELEMETRY: 'bus:telemetry',
  BUS_ONLINE: 'bus:online',
  BUS_OFFLINE: 'bus:offline',
  HEATMAP_UPDATE: 'heatmap:update',
  ALERT_CREATED: 'alert:created',
  ALERT_UPDATED: 'alert:updated',
} as const;

export const AHMEDABAD_CENTER: [number, number] = [23.0225, 72.5714];
export const SIMULATION_DISCLAIMER =
  'SIMULATED DEMO DATA · AHMEDABAD CORRIDOR (NO REAL TRANSIT AUTHORITY AFFILIATION)';

export * from './ahmedabad-routes.js';
