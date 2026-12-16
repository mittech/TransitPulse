import React, { useEffect, useState } from 'react';
import { X, Navigation, Gauge, Clock, Cpu, Route, AlertTriangle } from 'lucide-react';
import type { LiveBusState } from '@transitpulse/shared';
import { apiFetch } from '../api/client';

interface BusDetailResponse {
  id: string;
  fleetNumber: string;
  registrationPlate: string;
  model: string;
  capacity: number;
  assignedRoute: {
    id: string;
    code: string;
    name: string;
    colorHex: string;
    maxSpeedKmh: number;
  } | null;
  device: { id: string; deviceUid: string; status: string; lastHeartbeatAt: string | null } | null;
  trips: Array<{
    id: string;
    status: string;
    distanceMeters: number;
    maxSpeedKmh: number;
    pointCount: number;
  }>;
  alerts: Array<{
    id: string;
    type: string;
    severity: string;
    status: string;
    message: string;
    createdAt: string;
  }>;
}

interface BusTelemetryDrawerProps {
  bus: LiveBusState | null;
  onClose: () => void;
  onOpenTripHistory: (busId: string) => void;
}

export const BusTelemetryDrawer: React.FC<BusTelemetryDrawerProps> = ({
  bus,
  onClose,
  onOpenTripHistory,
}) => {
  const [detail, setDetail] = useState<BusDetailResponse | null>(null);

  useEffect(() => {
    if (!bus) {
      setDetail(null);
      return;
    }
    let active = true;
    apiFetch<{ data: BusDetailResponse }>(`/api/v1/tracking/buses/${bus.busId}`)
      .then((res) => {
        if (active) setDetail(res.data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [bus?.busId]);

  if (!bus) return null;

  const activeTrip = detail?.trips?.[0];

  return (
    <div className="w-80 bg-[#0D1424]/95 backdrop-blur border-l border-slate-800 h-full flex flex-col overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-sm text-slate-100">
              {bus.fleetNumber}
            </span>
            <span
              className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                bus.status === 'ONLINE'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-700/40 text-slate-400 border-slate-600/40'
              }`}
            >
              {bus.status}
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
            {bus.registrationPlate} · SIMULATED
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100"
          aria-label="Close telemetry drawer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 space-y-4 overflow-y-auto flex-1 text-xs">
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
            <div className="flex items-center gap-1.5 text-slate-400 mb-1">
              <Gauge className="w-3.5 h-3.5 text-sky-400" /> Speed
            </div>
            <div className="font-mono text-base font-semibold text-slate-100 tabular-nums">
              {bus.speedKmh.toFixed(1)} <span className="text-[11px] text-slate-400">km/h</span>
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5">
            <div className="flex items-center gap-1.5 text-slate-400 mb-1">
              <Navigation className="w-3.5 h-3.5 text-emerald-400" /> Heading
            </div>
            <div className="font-mono text-base font-semibold text-slate-100 tabular-nums">
              {Math.round(bus.heading)}°
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-slate-400 flex items-center gap-1.5">
              <Route className="w-3.5 h-3.5" /> Assigned Route
            </span>
            <span className="font-mono text-slate-200">{bus.routeCode || 'Unassigned'}</span>
          </div>
          <div className="text-[11px] text-slate-400 truncate">{bus.routeName || '—'}</div>
          <div className="pt-1 border-t border-slate-800/80 flex justify-between font-mono text-[11px]">
            <span className="text-slate-400">Coordinates</span>
            <span className="text-slate-200 tabular-nums">
              {bus.latitude.toFixed(5)}, {bus.longitude.toFixed(5)}
            </span>
          </div>
          <div className="flex justify-between font-mono text-[11px]">
            <span className="text-slate-400">H3 Cell (Res 8)</span>
            <span className="text-sky-300">{bus.h3Index || '—'}</span>
          </div>
          <div className="flex justify-between font-mono text-[11px]">
            <span className="text-slate-400 flex items-center gap-1">
              <Clock className="w-3 h-3" /> Last Seen
            </span>
            <span className="text-slate-300 tabular-nums">
              {bus.lastSeenAt ? new Date(bus.lastSeenAt).toLocaleTimeString('en-IN') : '—'}
            </span>
          </div>
        </div>

        {detail?.device && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-400 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-purple-400" /> GPS Device
              </span>
              <span className="font-mono text-slate-200">{detail.device.deviceUid}</span>
            </div>
            <div className="flex justify-between font-mono text-[11px]">
              <span className="text-slate-400">Seq / Status</span>
              <span className="text-slate-300 tabular-nums">
                #{bus.seq} · {detail.device.status}
              </span>
            </div>
          </div>
        )}

        {activeTrip && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-1.5">
            <div className="font-medium text-slate-200">Active Trip Summary</div>
            <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[11px]">
              <div>
                <div className="text-slate-500">Dist</div>
                <div className="text-slate-200 tabular-nums">
                  {(activeTrip.distanceMeters / 1000).toFixed(2)} km
                </div>
              </div>
              <div>
                <div className="text-slate-500">Max Spd</div>
                <div className="text-slate-200 tabular-nums">
                  {activeTrip.maxSpeedKmh.toFixed(0)} km/h
                </div>
              </div>
              <div>
                <div className="text-slate-500">Points</div>
                <div className="text-slate-200 tabular-nums">{activeTrip.pointCount}</div>
              </div>
            </div>
          </div>
        )}

        <div>
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-2 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> Recent Alerts
          </div>
          {!detail?.alerts?.length ? (
            <div className="text-slate-500 italic">No recent alerts for this bus.</div>
          ) : (
            <div className="space-y-1.5">
              {detail.alerts.slice(0, 4).map((a) => (
                <div key={a.id} className="rounded border border-slate-800 bg-slate-900/50 p-2">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className={a.severity === 'CRITICAL' ? 'text-red-400' : 'text-amber-400'}>
                      {a.type}
                    </span>
                    <span className="text-slate-400">{a.status}</span>
                  </div>
                  <div className="text-[11px] text-slate-300 mt-0.5">{a.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="p-3 border-t border-slate-800">
        <button
          onClick={() => onOpenTripHistory(bus.busId)}
          className="w-full rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 py-2 text-xs font-medium text-slate-100 transition-colors"
        >
          View Trip History & Replay
        </button>
      </div>
    </div>
  );
};
