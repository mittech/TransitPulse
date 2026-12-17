import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Clock, Gauge, Pause, Play, RefreshCw, RotateCcw, Route as RouteIcon } from 'lucide-react';
import { AHMEDABAD_CENTER } from '@transitpulse/shared';
import { apiFetch } from '../api/client';
import { useTransit } from '../context/TransitContext';
import { PageHeader } from '../components/PageHeader';
import type { TripItem, TripTelemetryResponse } from '../types/models';

interface TripsPageProps {
  initialBusId?: string | null;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDuration(startIso: string, endIso: string | null): string {
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '—';
  const totalMin = Math.floor((end - start) / 60000);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export const TripsPage: React.FC<TripsPageProps> = ({ initialBusId }) => {
  const { buses, routes } = useTransit();
  const [trips, setTrips] = useState<TripItem[]>([]);
  const [busFilter, setBusFilter] = useState<string>(initialBusId ?? '');
  const [routeFilter, setRouteFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TripTelemetryResponse | null>(null);
  const [cursorIndex, setCursorIndex] = useState<number>(0);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 4 | 8>(2);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const cursorMarkerRef = useRef<L.CircleMarker | null>(null);

  useEffect(() => {
    if (initialBusId) setBusFilter(initialBusId);
  }, [initialBusId]);

  const loadTrips = useCallback(async () => {
    const params = new URLSearchParams({ limit: '50' });
    if (busFilter) params.set('busId', busFilter);
    if (routeFilter) params.set('routeId', routeFilter);
    if (statusFilter) params.set('status', statusFilter);
    const res = await apiFetch<{ data: TripItem[] }>(`/api/v1/trips?${params.toString()}`);
    setTrips(res.data);
    setSelectedTripId((curr) => {
      if (res.data.length === 0) return null;
      if (curr && res.data.some((t) => t.id === curr)) return curr;
      return res.data[0].id;
    });
  }, [busFilter, routeFilter, statusFilter]);

  useEffect(() => {
    void loadTrips();
  }, [loadTrips]);

  useEffect(() => {
    if (!selectedTripId) return;
    setPlaying(false);
    apiFetch<{ data: TripTelemetryResponse }>(`/api/v1/trips/${selectedTripId}/telemetry`)
      .then((res) => {
        setTelemetry(res.data);
        setCursorIndex(Math.max(0, res.data.points.length - 1));
      })
      .catch(() => {});
  }, [selectedTripId]);

  // Split chronological in-order points into continuous segments, excluding invalid teleportation gaps
  const trajectoryStats = useMemo(() => {
    if (!telemetry)
      return {
        segments: [] as [number, number][][],
        excludedGaps: 0,
        chronological: [] as TripTelemetryResponse['points'],
      };
    const chronological = [...telemetry.points].sort(
      (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt),
    );
    const segments: [number, number][][] = [];
    let currentSeg: [number, number][] = [];
    let excludedGaps = 0;
    let lastValidPt: TripTelemetryResponse['points'][number] | null = null;

    for (let i = 0; i < chronological.length; i++) {
      const pt = chronological[i];
      if (pt.isOutOfOrder) continue;

      if (currentSeg.length === 0 || !lastValidPt) {
        currentSeg.push([pt.latitude, pt.longitude]);
        lastValidPt = pt;
        continue;
      }

      const dtSec = (Date.parse(pt.recordedAt) - Date.parse(lastValidPt.recordedAt)) / 1000;
      const distM = haversineMeters(
        lastValidPt.latitude,
        lastValidPt.longitude,
        pt.latitude,
        pt.longitude,
      );
      const impliedKmh = dtSec > 0 ? (distM / dtSec) * 3.6 : Infinity;

      if (dtSec <= 0 || dtSec > 120 || distM > 2000 || impliedKmh > 130) {
        excludedGaps++;
        if (currentSeg.length >= 1) segments.push(currentSeg);
        currentSeg = [[pt.latitude, pt.longitude]];
      } else {
        currentSeg.push([pt.latitude, pt.longitude]);
      }
      lastValidPt = pt;
    }

    if (currentSeg.length >= 1) segments.push(currentSeg);
    return { segments, excludedGaps, chronological };
  }, [telemetry]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, { center: AHMEDABAD_CENTER, zoom: 12 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(mapContainerRef.current);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layer = layerRef.current;
    const map = mapRef.current;
    if (!layer || !map || !telemetry) return;

    layer.clearLayers();
    cursorMarkerRef.current = null;

    const boundsPts: [number, number][] = [];

    if (telemetry.plannedGeometry) {
      const plannedLatLngs: [number, number][] = telemetry.plannedGeometry.coordinates.map(
        ([lng, lat]) => [lat, lng],
      );
      plannedLatLngs.forEach((p) => boundsPts.push(p));
      L.polyline(plannedLatLngs, {
        color: '#94A3B8',
        weight: 4,
        dashArray: '8 8',
        opacity: 0.65,
      })
        .bindTooltip('Planned PostGIS Corridor')
        .addTo(layer);
    }

    for (const seg of trajectoryStats.segments) {
      seg.forEach((p) => boundsPts.push(p));
      if (seg.length >= 2) {
        L.polyline(seg, {
          color: telemetry.trip.route.colorHex || '#38BDF8',
          weight: 5,
          opacity: 0.95,
        })
          .bindTooltip('Actual Traveled Path')
          .addTo(layer);
      } else if (seg.length === 1) {
        L.circleMarker(seg[0], {
          radius: 3.5,
          color: telemetry.trip.route.colorHex || '#38BDF8',
          fillOpacity: 0.9,
        }).addTo(layer);
      }
    }

    for (const p of trajectoryStats.chronological) {
      if (p.isOutOfOrder) {
        L.circleMarker([p.latitude, p.longitude], {
          radius: 5,
          color: '#F59E0B',
          fillColor: '#F59E0B',
          fillOpacity: 0.9,
        })
          .bindTooltip(`Out-of-order archived point (seq ${p.seq})`)
          .addTo(layer);
      }
    }

    if (boundsPts.length > 0) {
      map.fitBounds(L.latLngBounds(boundsPts).pad(0.18));
    }
  }, [telemetry, trajectoryStats]);

  useEffect(() => {
    const layer = layerRef.current;
    const pts = trajectoryStats.chronological;
    if (!layer || pts.length === 0) return;

    const pt = pts[Math.min(cursorIndex, pts.length - 1)];
    if (!pt) return;

    if (!cursorMarkerRef.current) {
      cursorMarkerRef.current = L.circleMarker([pt.latitude, pt.longitude], {
        radius: 8,
        color: '#FFFFFF',
        weight: 2.5,
        fillColor: '#10B981',
        fillOpacity: 1,
      }).addTo(layer);
    } else {
      cursorMarkerRef.current.setLatLng([pt.latitude, pt.longitude]);
    }
  }, [cursorIndex, trajectoryStats.chronological]);

  useEffect(() => {
    const pts = trajectoryStats.chronological;
    if (!playing || pts.length === 0) return;
    const stepMs = Math.max(40, Math.round(500 / playbackSpeed));
    const timer = setInterval(() => {
      setCursorIndex((prev) => {
        if (prev >= pts.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, stepMs);
    return () => clearInterval(timer);
  }, [playing, playbackSpeed, trajectoryStats.chronological]);

  const currentPoint = trajectoryStats.chronological[cursorIndex];
  const selectedTrip = telemetry?.trip;

  return (
    <div className="p-5 h-full flex flex-col gap-4 overflow-hidden">
      <PageHeader
        title="Trip History & Breadcrumb Replay"
        subtitle="Chronological GPS trajectory playback comparing planned PostGIS corridors against validated travel segments."
        actions={
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="Filter trips by bus"
              value={busFilter}
              onChange={(e) => setBusFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
            >
              <option value="">All Buses</option>
              {buses.map((b) => (
                <option key={b.busId} value={b.busId}>
                  {b.fleetNumber}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter trips by route"
              value={routeFilter}
              onChange={(e) => setRouteFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
            >
              <option value="">All Routes</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter trips by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
            >
              <option value="">All Statuses</option>
              <option value="IN_PROGRESS">IN_PROGRESS</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="SCHEDULED">SCHEDULED</option>
            </select>
            <button
              type="button"
              onClick={() => void loadTrips()}
              className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
              title="Refresh trips"
              aria-label="Refresh trips"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-0">
        <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-[#0D1424] overflow-y-auto divide-y divide-slate-800/70">
          {trips.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No trips found.</div>
          ) : (
            trips.map((t) => (
              <button
                key={t.id}
                type="button"
                data-testid={`trip-card-${t.id}`}
                onClick={() => setSelectedTripId(t.id)}
                className={`w-full text-left p-3.5 hover:bg-slate-800/40 transition-colors ${
                  selectedTripId === t.id ? 'bg-sky-500/10 border-l-2 border-sky-500' : ''
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold text-slate-100">
                    {t.bus.fleetNumber}
                  </span>
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    {t.status}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 mt-1">
                  {t.route.code} · {t.pointCount} pts · {(t.distanceMeters / 1000).toFixed(2)} km
                </div>
                <div className="text-[10px] font-mono text-slate-400 mt-1 tabular-nums flex justify-between">
                  <span>Duration {formatDuration(t.startedAt, t.endedAt)}</span>
                  <span>
                    Max {t.maxSpeedKmh.toFixed(1)} km/h · {t.alertCount} alerts
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#0D1424] flex flex-col overflow-hidden">
          {selectedTrip && (
            <div
              data-testid="trip-summary-metrics"
              className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/50 flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono"
            >
              <div className="flex flex-wrap items-center gap-4 text-slate-300">
                <span className="flex items-center gap-1.5 font-semibold text-slate-100">
                  <RouteIcon className="w-3.5 h-3.5 text-sky-400" />
                  {selectedTrip.bus.fleetNumber} ({selectedTrip.route.code})
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <Clock className="w-3 h-3 text-slate-400" />
                  {new Date(selectedTrip.startedAt).toLocaleTimeString('en-IN')} →{' '}
                  {selectedTrip.endedAt
                    ? new Date(selectedTrip.endedAt).toLocaleTimeString('en-IN')
                    : 'Active'}{' '}
                  ({formatDuration(selectedTrip.startedAt, selectedTrip.endedAt)})
                </span>
                <span className="tabular-nums text-emerald-300">
                  {(selectedTrip.distanceMeters / 1000).toFixed(2)} km
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <Gauge className="w-3 h-3 text-slate-400" />
                  Max {selectedTrip.maxSpeedKmh.toFixed(1)} km/h
                </span>
              </div>
              <div className="flex items-center gap-3 text-[10px]">
                <span className="inline-flex items-center gap-1 text-slate-400">
                  <span className="w-4 border-t-2 border-dashed border-slate-400" /> Planned
                </span>
                <span className="inline-flex items-center gap-1 text-slate-200">
                  <span
                    className="w-4 border-t-2"
                    style={{ borderColor: selectedTrip.route.colorHex || '#38BDF8' }}
                  />{' '}
                  Actual
                </span>
                {trajectoryStats.excludedGaps > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                    {trajectoryStats.excludedGaps} invalid gap
                    {trajectoryStats.excludedGaps === 1 ? '' : 's'} omitted
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="flex-1 relative min-h-[320px]">
            <div ref={mapContainerRef} className="w-full h-full tp-map-dark" />
          </div>

          <div className="p-3 border-t border-slate-800 bg-slate-900/70 flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => {
                if (!trajectoryStats.chronological.length) return;
                if (cursorIndex >= trajectoryStats.chronological.length - 1) setCursorIndex(0);
                setPlaying((p) => !p);
              }}
              disabled={!trajectoryStats.chronological.length}
              className="inline-flex items-center gap-1.5 rounded bg-sky-700 hover:bg-sky-600 disabled:opacity-40 px-3 py-1.5 text-white font-medium"
            >
              {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {playing ? 'Pause' : 'Replay'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setCursorIndex(0);
              }}
              className="p-1.5 rounded border border-slate-700 text-slate-300 hover:bg-slate-800"
              title="Reset replay"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <div className="flex rounded-lg border border-slate-700 overflow-hidden font-mono text-[11px]">
              {([1, 2, 4, 8] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setPlaybackSpeed(spd)}
                  className={`px-2 py-1 ${
                    playbackSpeed === spd
                      ? 'bg-sky-700 text-white'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <input
              type="range"
              aria-label="Trip replay timeline position"
              min={0}
              max={Math.max(0, trajectoryStats.chronological.length - 1)}
              value={cursorIndex}
              onChange={(e) => setCursorIndex(Number(e.target.value))}
              className="flex-1 accent-sky-500 min-w-[120px]"
            />
            <div
              data-testid="trip-replay-readout"
              className="font-mono text-[11px] text-slate-300 tabular-nums"
            >
              {currentPoint
                ? `${new Date(currentPoint.recordedAt).toLocaleTimeString('en-IN')} · ${currentPoint.speedKmh.toFixed(1)} km/h`
                : 'No telemetry recorded yet'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
