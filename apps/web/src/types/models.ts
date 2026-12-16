import type {
  AlertSeverity,
  AlertStatus,
  AlertType,
  BusOperationalStatus,
  ConnectivityStatus,
  DeviceStatus,
  HeatmapCell,
  LiveBusState,
  RealtimeAlertEvent,
  TripStatus,
  UserRole,
} from '@transitpulse/shared';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
}

export interface RouteStop {
  id: string;
  routeId: string;
  sequenceOrder: number;
  name: string;
  latitude: number;
  longitude: number;
}

export interface RouteItem {
  id: string;
  code: string;
  name: string;
  colorHex: string;
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  distanceMeters: number;
  maxSpeedKmh: number;
  deviationThresholdMeters: number;
  isActive: boolean;
  isSimulated: boolean;
  busCount: number;
  onlineBusCount: number;
  stops: RouteStop[];
}

export interface OverviewSummary {
  totalBuses: number;
  onlineBuses: number;
  offlineBuses: number;
  activeTrips: number;
  avgFleetSpeedKmh: number;
  activeH3Cells: number;
  openAlerts: {
    totalOpen: number;
    overspeed: number;
    routeDeviation: number;
  };
  routeSummaries: Array<{
    id: string;
    code: string;
    name: string;
    colorHex: string;
    maxSpeedKmh: number;
    distanceMeters: number;
    totalBuses: number;
    onlineBuses: number;
    avgSpeedKmh: number;
  }>;
}

export interface BusItem {
  id: string;
  fleetNumber: string;
  registrationPlate: string;
  model: string;
  capacity: number;
  assignedRouteId: string | null;
  operationalStatus: BusOperationalStatus;
  connectivityStatus: ConnectivityStatus;
  lastSeenAt: string | null;
  lastLatitude: number | null;
  lastLongitude: number | null;
  lastSpeedKmh: number | null;
  lastHeading: number | null;
  lastH3Index: string | null;
  isSimulated: boolean;
  assignedRoute: { id: string; code: string; name: string; colorHex: string } | null;
  device: {
    id: string;
    deviceUid: string;
    status: DeviceStatus;
    lastHeartbeatAt: string | null;
  } | null;
}

export interface DeviceItem {
  id: string;
  deviceUid: string;
  apiKeyPrefix: string;
  firmwareVersion: string;
  busId: string | null;
  status: DeviceStatus;
  lastHeartbeatAt: string | null;
  isSimulated: boolean;
  bus: {
    id: string;
    fleetNumber: string;
    registrationPlate: string;
    connectivityStatus: ConnectivityStatus;
  } | null;
}

export interface TripItem {
  id: string;
  busId: string;
  routeId: string;
  status: TripStatus;
  startedAt: string;
  endedAt: string | null;
  distanceMeters: number;
  maxSpeedKmh: number;
  pointCount: number;
  alertCount: number;
  bus: { id: string; fleetNumber: string; registrationPlate: string };
  route: { id: string; code: string; name: string; colorHex: string };
}

export interface TripTelemetryResponse {
  trip: TripItem;
  plannedGeometry: { type: 'LineString'; coordinates: [number, number][] } | null;
  points: Array<{
    id: string;
    seq: number;
    recordedAt: string;
    latitude: number;
    longitude: number;
    speedKmh: number;
    heading: number;
    h3Res8: string;
    isOutOfOrder: boolean;
  }>;
}

export interface AnalyticsBucket {
  bucket: string;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  sampleCount: number;
  overspeedAlerts: number;
  deviationAlerts: number;
}

export interface AnalyticsResponse {
  windowMinutes: number;
  bucketSeconds: number;
  series: AnalyticsBucket[];
}

export interface AlertItem {
  id: string;
  busId: string;
  routeId: string | null;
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
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
  bus: { id: string; fleetNumber: string };
  route: { id: string; code: string; name: string } | null;
  ackUser: { id: string; fullName: string; email: string } | null;
}

export interface AuditLogItem {
  id: string;
  actorUserId: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  ipAddress: string | null;
  requestId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actor: { id: string; email: string; fullName: string; role: UserRole } | null;
}

export type { HeatmapCell, LiveBusState, RealtimeAlertEvent };
