import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  SOCKET_EVENTS,
  SOCKET_NAMESPACE,
  type HeatmapCell,
  type HeatmapDeltaEvent,
  type HeatmapSnapshot,
  type LiveBusState,
  type RealtimeAlertEvent,
} from '@transitpulse/shared';
import { apiFetch, getAccessToken, refreshSession, setAccessToken } from '../api/client';
import type {
  AlertItem,
  AnalyticsBucket,
  AnalyticsResponse,
  AuthUser,
  OverviewSummary,
  RouteItem,
} from '../types/models';

export type WsStatus = 'disconnected' | 'connecting' | 'connected';

interface TransitContextValue {
  user: AuthUser | null;
  authReady: boolean;
  wsStatus: WsStatus;
  lastSyncedAt: string | null;
  syncError: string | null;
  loadingSnapshots: boolean;
  buses: LiveBusState[];
  routes: RouteItem[];
  heatmapCells: HeatmapCell[];
  alerts: AlertItem[];
  overview: OverviewSummary | null;
  analyticsSeries: AnalyticsBucket[];
  selectedBusId: string | null;
  setSelectedBusId: (busId: string | null) => void;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshAllSnapshots: () => Promise<void>;
  acknowledgeAlert: (alertId: string) => Promise<void>;
  resolveAlert: (alertId: string, note?: string) => Promise<void>;
}

const TransitContext = createContext<TransitContextValue | null>(null);

function parseJwtExpMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(base64)) as { exp?: unknown };
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export const TransitProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [wsStatus, setWsStatus] = useState<WsStatus>('disconnected');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [busesMap, setBusesMap] = useState<Map<string, LiveBusState>>(new Map());
  const [routes, setRoutes] = useState<RouteItem[]>([]);
  const [heatmapMap, setHeatmapMap] = useState<Map<string, HeatmapCell>>(new Map());
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [activeTripsCount, setActiveTripsCount] = useState<number>(0);
  const [analyticsSeries, setAnalyticsSeries] = useState<AnalyticsBucket[]>([]);
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const snapshotSeqRef = useRef<number>(0);

  const refreshAllSnapshots = useCallback(async () => {
    if (!getAccessToken()) return;
    const reqSeq = ++snapshotSeqRef.current;
    setLoadingSnapshots(true);
    setSyncError(null);
    try {
      const [liveRes, routesRes, heatRes, alertsRes, overviewRes, analyticsRes] = await Promise.all(
        [
          apiFetch<{ data: LiveBusState[] }>('/api/v1/tracking/live'),
          apiFetch<{ data: RouteItem[] }>('/api/v1/routes'),
          apiFetch<{ data: HeatmapSnapshot }>('/api/v1/heatmap/live'),
          apiFetch<{ data: AlertItem[] }>('/api/v1/alerts?limit=60'),
          apiFetch<{ data: OverviewSummary }>('/api/v1/tracking/overview'),
          apiFetch<{ data: AnalyticsResponse }>('/api/v1/tracking/analytics?minutes=60'),
        ],
      );

      // Ignore stale out-of-order REST snapshots
      if (reqSeq !== snapshotSeqRef.current) return;

      // Merge REST snapshot cleanly without overwriting newer Socket.IO deltas
      setBusesMap((prev) => {
        const next = new Map<string, LiveBusState>();
        for (const incoming of liveRes.data) {
          const cur = prev.get(incoming.busId);
          if (
            cur &&
            cur.lastSeenAt &&
            incoming.lastSeenAt &&
            Date.parse(cur.lastSeenAt) > Date.parse(incoming.lastSeenAt)
          ) {
            next.set(incoming.busId, cur);
          } else {
            next.set(incoming.busId, incoming);
          }
        }
        return next;
      });

      setRoutes(routesRes.data);
      setHeatmapMap(new Map(heatRes.data.cells.map((c) => [c.h3Index, c])));
      setAlerts(alertsRes.data);
      setActiveTripsCount(overviewRes.data.activeTrips);
      setAnalyticsSeries(analyticsRes.data.series);
      setLastSyncedAt(new Date().toISOString());
    } catch (err) {
      if (reqSeq === snapshotSeqRef.current) {
        setSyncError(err instanceof Error ? err.message : 'Failed to synchronize telemetry');
      }
    } finally {
      if (reqSeq === snapshotSeqRef.current) {
        setLoadingSnapshots(false);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    refreshSession()
      .then((res) => {
        if (!active) return;
        if (res) {
          setUser(res.user);
        }
      })
      .finally(() => {
        if (active) setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!user) {
      socketRef.current?.disconnect();
      socketRef.current = null;
      setWsStatus('disconnected');
      return;
    }

    void refreshAllSnapshots();

    const token = getAccessToken();
    if (!token) return;

    setWsStatus('connecting');
    const socket = io(SOCKET_NAMESPACE, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let unmounted = false;

    const scheduleProactiveRefresh = (jwtToken: string) => {
      if (refreshTimer) clearTimeout(refreshTimer);
      const expMs = parseJwtExpMs(jwtToken);
      if (!expMs) return;
      const delayMs = Math.max(10_000, expMs - Date.now() - 45_000);
      refreshTimer = setTimeout(
        () => {
          void reauthenticateSocket();
        },
        Math.min(delayMs, 2_147_483_647),
      );
    };

    const reauthenticateSocket = async () => {
      if (unmounted) return;
      const refreshed = await refreshSession();
      if (unmounted) return;
      if (!refreshed) {
        setAccessToken(null);
        setUser(null);
        socket.disconnect();
        return;
      }
      socket.auth = { token: refreshed.accessToken };
      scheduleProactiveRefresh(refreshed.accessToken);
      if (socket.connected) {
        socket.emit('auth:refresh', { token: refreshed.accessToken }, (ack?: { ok?: boolean }) => {
          if (ack && ack.ok === false) {
            socket.disconnect();
            socket.connect();
          }
        });
      } else {
        socket.connect();
      }
    };

    scheduleProactiveRefresh(token);

    socket.on('connect', () => {
      setWsStatus('connected');
      void refreshAllSnapshots();
    });

    socket.on('disconnect', () => {
      setWsStatus('disconnected');
    });

    socket.on('auth:expired', () => {
      setWsStatus('disconnected');
      void reauthenticateSocket();
    });

    socket.on('connect_error', (err) => {
      setWsStatus('disconnected');
      if (
        err?.message === 'TOKEN_EXPIRED' ||
        err?.message === 'INVALID_TOKEN' ||
        err?.message === 'SESSION_REVOKED' ||
        err?.message === 'ACCOUNT_INACTIVE' ||
        err?.message === 'UNAUTHORIZED'
      ) {
        void reauthenticateSocket();
      }
    });

    socket.on(SOCKET_EVENTS.BUS_TELEMETRY, (payload: LiveBusState) => {
      setBusesMap((prev) => {
        const next = new Map(prev);
        next.set(payload.busId, payload);
        return next;
      });
      setLastSyncedAt(new Date().toISOString());
    });

    socket.on(SOCKET_EVENTS.BUS_ONLINE, (payload: { busId: string; lastSeenAt: string }) => {
      setBusesMap((prev) => {
        const cur = prev.get(payload.busId);
        if (!cur) return prev;
        const next = new Map(prev);
        next.set(payload.busId, { ...cur, status: 'ONLINE', lastSeenAt: payload.lastSeenAt });
        return next;
      });
      setLastSyncedAt(new Date().toISOString());
    });

    socket.on(SOCKET_EVENTS.BUS_OFFLINE, (payload: { busId: string; lastSeenAt: string }) => {
      setBusesMap((prev) => {
        const cur = prev.get(payload.busId);
        if (!cur) return prev;
        const next = new Map(prev);
        next.set(payload.busId, {
          ...cur,
          status: 'OFFLINE',
          speedKmh: 0,
          lastSeenAt: payload.lastSeenAt,
        });
        return next;
      });
      setLastSyncedAt(new Date().toISOString());
    });

    socket.on(SOCKET_EVENTS.HEATMAP_UPDATE, (delta: HeatmapDeltaEvent) => {
      setHeatmapMap((prev) => {
        const next = new Map(prev);
        for (const h3Index of delta.removedCells) {
          next.delete(h3Index);
        }
        for (const cell of delta.updatedCells) {
          if (cell.busCount > 0) {
            next.set(cell.h3Index, cell);
          } else {
            next.delete(cell.h3Index);
          }
        }
        return next;
      });
      setLastSyncedAt(new Date().toISOString());
    });

    socket.on(SOCKET_EVENTS.ALERT_CREATED, (evt: RealtimeAlertEvent) => {
      const alertItem: AlertItem = {
        id: evt.id,
        busId: evt.busId,
        routeId: evt.routeId,
        tripId: evt.tripId,
        type: evt.type,
        severity: evt.severity,
        status: evt.status,
        measuredValue: evt.measuredValue,
        thresholdValue: evt.thresholdValue,
        occurrenceCount: evt.occurrenceCount ?? 1,
        firstSeenAt: evt.firstSeenAt ?? evt.createdAt,
        lastSeenAt: evt.lastSeenAt ?? evt.createdAt,
        autoResolved: evt.autoResolved ?? false,
        latitude: evt.latitude,
        longitude: evt.longitude,
        message: evt.message,
        acknowledgedAt: null,
        resolvedAt: null,
        resolutionNote: null,
        createdAt: evt.createdAt,
        bus: { id: evt.busId, fleetNumber: evt.fleetNumber },
        route:
          evt.routeId && evt.routeCode
            ? { id: evt.routeId, code: evt.routeCode, name: evt.routeCode }
            : null,
        ackUser: null,
      };
      setAlerts((prev) => [alertItem, ...prev.filter((a) => a.id !== evt.id)].slice(0, 60));
      setLastSyncedAt(new Date().toISOString());
    });

    socket.on(
      SOCKET_EVENTS.ALERT_UPDATED,
      (evt: {
        id: string;
        status: AlertItem['status'];
        severity?: AlertItem['severity'];
        measuredValue?: number;
        occurrenceCount?: number;
        lastSeenAt?: string;
        message?: string;
        autoResolved?: boolean;
        acknowledgedAt: string | null;
        resolvedAt: string | null;
      }) => {
        setAlerts((prev) =>
          prev.map((a) =>
            a.id === evt.id
              ? {
                  ...a,
                  status: evt.status,
                  ...(evt.severity ? { severity: evt.severity } : {}),
                  ...(evt.measuredValue !== undefined ? { measuredValue: evt.measuredValue } : {}),
                  ...(evt.occurrenceCount !== undefined
                    ? { occurrenceCount: evt.occurrenceCount }
                    : {}),
                  ...(evt.lastSeenAt ? { lastSeenAt: evt.lastSeenAt } : {}),
                  ...(evt.message ? { message: evt.message } : {}),
                  ...(evt.autoResolved !== undefined ? { autoResolved: evt.autoResolved } : {}),
                  acknowledgedAt: evt.acknowledgedAt,
                  resolvedAt: evt.resolvedAt,
                }
              : a,
          ),
        );
      },
    );

    // Periodic analytics & heatmap reconciliation sync every 30s
    const analyticsTimer = setInterval(() => {
      Promise.all([
        apiFetch<{ data: AnalyticsResponse }>('/api/v1/tracking/analytics?minutes=60'),
        apiFetch<{ data: HeatmapSnapshot }>('/api/v1/heatmap/live'),
      ])
        .then(([anRes, heatRes]) => {
          setAnalyticsSeries(anRes.data.series);
          setHeatmapMap(new Map(heatRes.data.cells.map((c) => [c.h3Index, c])));
        })
        .catch(() => {});
    }, 30000);

    return () => {
      unmounted = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      clearInterval(analyticsTimer);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user, refreshAllSnapshots]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiFetch<{
      data: { accessToken: string; user: AuthUser };
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      skipAuthRetry: true,
    });
    setAccessToken(res.data.accessToken);
    setUser(res.data.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Ignore logout network failures
    } finally {
      setAccessToken(null);
      setUser(null);
      setBusesMap(new Map());
      setHeatmapMap(new Map());
      setAlerts([]);
      setAnalyticsSeries([]);
      setLastSyncedAt(null);
    }
  }, []);

  const acknowledgeAlert = useCallback(async (alertId: string) => {
    await apiFetch(`/api/v1/alerts/${alertId}/acknowledge`, { method: 'PATCH' });
  }, []);

  const resolveAlert = useCallback(async (alertId: string, resolutionNote?: string) => {
    await apiFetch(`/api/v1/alerts/${alertId}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ resolutionNote }),
    });
  }, []);

  const buses = useMemo(
    () => Array.from(busesMap.values()).sort((a, b) => a.fleetNumber.localeCompare(b.fleetNumber)),
    [busesMap],
  );

  const heatmapCells = useMemo(
    () => Array.from(heatmapMap.values()).sort((a, b) => b.busCount - a.busCount),
    [heatmapMap],
  );

  // Authoritative unified overview derived directly from live state so all UI views agree 100%
  const overview = useMemo<OverviewSummary | null>(() => {
    if (buses.length === 0 && routes.length === 0) return null;
    const onlineBuses = buses.filter((b) => b.status === 'ONLINE');
    const avgFleetSpeedKmh =
      onlineBuses.length > 0
        ? Number((onlineBuses.reduce((s, b) => s + b.speedKmh, 0) / onlineBuses.length).toFixed(1))
        : 0;

    const activeAlerts = alerts.filter((a) => a.status !== 'RESOLVED');
    const overspeedCount = activeAlerts.filter((a) => a.type === 'OVERSPEED').length;
    const deviationCount = activeAlerts.filter((a) => a.type === 'ROUTE_DEVIATION').length;

    const routeSummaries = routes.map((r) => {
      const assigned = buses.filter((b) => b.routeId === r.id);
      const online = assigned.filter((b) => b.status === 'ONLINE');
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        colorHex: r.colorHex,
        maxSpeedKmh: r.maxSpeedKmh,
        distanceMeters: r.distanceMeters,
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
      avgFleetSpeedKmh,
      activeH3Cells: heatmapCells.length,
      openAlerts: {
        totalOpen: activeAlerts.length,
        overspeed: overspeedCount,
        routeDeviation: deviationCount,
      },
      routeSummaries,
    };
  }, [buses, routes, alerts, heatmapCells, activeTripsCount]);

  // Keep routes onlineBusCount synced with live buses
  const syncedRoutes = useMemo(
    () =>
      routes.map((r) => {
        const assigned = buses.filter((b) => b.routeId === r.id);
        const online = assigned.filter((b) => b.status === 'ONLINE');
        return {
          ...r,
          busCount: assigned.length || r.busCount,
          onlineBusCount: assigned.length > 0 ? online.length : r.onlineBusCount,
        };
      }),
    [routes, buses],
  );

  const value: TransitContextValue = {
    user,
    authReady,
    wsStatus,
    lastSyncedAt,
    syncError,
    loadingSnapshots,
    buses,
    routes: syncedRoutes,
    heatmapCells,
    alerts,
    overview,
    analyticsSeries,
    selectedBusId,
    setSelectedBusId,
    login,
    logout,
    refreshAllSnapshots,
    acknowledgeAlert,
    resolveAlert,
  };

  return <TransitContext.Provider value={value}>{children}</TransitContext.Provider>;
};

export function useTransit(): TransitContextValue {
  const ctx = useContext(TransitContext);
  if (!ctx) throw new Error('useTransit must be used within TransitProvider');
  return ctx;
}
