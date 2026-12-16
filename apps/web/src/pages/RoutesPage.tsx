import React, { useEffect, useState } from 'react';
import { Gauge, MapPin, Route as RouteIcon, Ruler } from 'lucide-react';
import { useTransit } from '../context/TransitContext';
import { apiFetch } from '../api/client';
import { LiveMapCanvas } from '../components/LiveMapCanvas';
import { PageHeader } from '../components/PageHeader';

export const RoutesPage: React.FC = () => {
  const { user, routes, buses, heatmapCells, alerts, refreshAllSnapshots } = useTransit();
  const [selectedRouteId, setSelectedRouteId] = useState<string>(routes[0]?.id ?? '');
  const [showBuffer, setShowBuffer] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const canWrite = user?.role === 'ADMIN' || user?.role === 'OPERATOR';
  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;

  const [maxSpeed, setMaxSpeed] = useState<number>(activeRoute?.maxSpeedKmh ?? 60);
  const [devMeters, setDevMeters] = useState<number>(activeRoute?.deviationThresholdMeters ?? 150);

  useEffect(() => {
    if (activeRoute) {
      setMaxSpeed(activeRoute.maxSpeedKmh);
      setDevMeters(activeRoute.deviationThresholdMeters);
    }
  }, [activeRoute?.id]);

  const handleSelectRoute = (id: string) => {
    setSelectedRouteId(id);
    setSaveMessage(null);
    setSaveError(null);
    const found = routes.find((r) => r.id === id);
    if (found) {
      setMaxSpeed(found.maxSpeedKmh);
      setDevMeters(found.deviationThresholdMeters);
    }
  };

  const handleUpdateThresholds = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRoute) return;
    setSaveMessage(null);
    setSaveError(null);
    if (maxSpeed < 10 || maxSpeed > 140 || devMeters < 20 || devMeters > 2000) {
      setSaveError('Speed must be 10–140 km/h and deviation buffer 20–2000 m.');
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/api/v1/routes/${activeRoute.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          maxSpeedKmh: Number(maxSpeed),
          deviationThresholdMeters: Number(devMeters),
        }),
      });
      setSaveMessage('Spatial rule thresholds updated.');
      await refreshAllSnapshots();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-5 h-full flex flex-col gap-4 overflow-hidden">
      <PageHeader
        title="Routes & Stops (Simulated Ahmedabad)"
        subtitle="5 synthetic PostGIS LineString corridors with numbered stops, origin/terminal markers, and live connectivity."
        actions={
          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={showBuffer}
              onChange={(e) => setShowBuffer(e.target.checked)}
            />
            Show Deviation Corridor Buffer
          </label>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-0">
        {/* Left: Route selector + stops */}
        <div className="lg:col-span-5 flex flex-col gap-3 min-h-0 overflow-y-auto pr-1">
          {routes.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => handleSelectRoute(r.id)}
              className={`text-left rounded-xl border p-3.5 transition-colors ${
                activeRoute?.id === r.id
                  ? 'border-sky-500/60 bg-sky-500/10'
                  : 'border-slate-800 bg-[#0D1424] hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-semibold text-slate-100 flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: r.colorHex }}
                  />
                  {r.code}
                </span>
                <span className="font-mono text-[11px] tabular-nums">
                  <span className="text-emerald-400">{r.onlineBusCount}</span>
                  <span className="text-slate-400">/{r.busCount} online</span>
                  <span className="text-slate-400">
                    {' '}
                    · {(r.distanceMeters / 1000).toFixed(1)} km
                  </span>
                </span>
              </div>
              <div className="text-xs text-slate-300 mt-1">{r.name}</div>
              <div className="mt-2 flex items-center gap-4 text-[11px] font-mono text-slate-400">
                <span className="flex items-center gap-1">
                  <Gauge className="w-3 h-3" /> Max {r.maxSpeedKmh} km/h
                </span>
                <span className="flex items-center gap-1">
                  <Ruler className="w-3 h-3" /> Buffer {r.deviationThresholdMeters} m
                </span>
                <span>{r.stops.length} stops</span>
              </div>
            </button>
          ))}

          {activeRoute && (
            <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
                <span className="flex items-center gap-1.5">
                  <RouteIcon className="w-3.5 h-3.5 text-sky-400" />
                  {activeRoute.code} Stop Sequence
                </span>
                <span className="font-mono text-[11px] text-emerald-400">
                  {activeRoute.onlineBusCount}/{activeRoute.busCount} Online
                </span>
              </div>
              <ol className="space-y-1.5 text-xs">
                {activeRoute.stops.map((s, idx) => (
                  <li key={s.id} className="flex items-center justify-between text-slate-300">
                    <span className="flex items-center gap-2">
                      <span className="font-mono text-[10px] w-5 h-5 rounded-full bg-slate-800 flex items-center justify-center text-slate-200">
                        {s.sequenceOrder}
                      </span>
                      <span>{s.name}</span>
                      {idx === 0 && (
                        <span className="text-[9px] font-mono px-1 rounded bg-emerald-500/15 text-emerald-300">
                          START
                        </span>
                      )}
                      {idx === activeRoute.stops.length - 1 && (
                        <span className="text-[9px] font-mono px-1 rounded bg-rose-500/15 text-rose-300">
                          END
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {s.latitude.toFixed(4)}, {s.longitude.toFixed(4)}
                    </span>
                  </li>
                ))}
              </ol>

              {canWrite && (
                <form
                  onSubmit={handleUpdateThresholds}
                  className="pt-3 border-t border-slate-800 space-y-2 text-xs"
                >
                  <div className="grid grid-cols-3 gap-2 items-end">
                    <div>
                      <label
                        htmlFor="route-max-speed"
                        className="block text-[10px] text-slate-400 mb-1"
                      >
                        Max Speed (km/h)
                      </label>
                      <input
                        id="route-max-speed"
                        name="maxSpeedKmh"
                        type="number"
                        min={10}
                        max={140}
                        value={maxSpeed}
                        onChange={(e) => setMaxSpeed(Number(e.target.value))}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100 font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="route-dev-meters"
                        className="block text-[10px] text-slate-400 mb-1"
                      >
                        Deviation (m)
                      </label>
                      <input
                        id="route-dev-meters"
                        name="deviationThresholdMeters"
                        type="number"
                        min={20}
                        max={2000}
                        value={devMeters}
                        onChange={(e) => setDevMeters(Number(e.target.value))}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100 font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={saving}
                      className="rounded bg-sky-700 hover:bg-sky-600 py-1.5 px-2.5 text-xs font-medium text-white"
                    >
                      {saving ? 'Saving...' : 'Update Rules'}
                    </button>
                  </div>
                  {saveMessage && <div className="text-[11px] text-emerald-400">{saveMessage}</div>}
                  {saveError && <div className="text-[11px] text-red-400">{saveError}</div>}
                </form>
              )}
            </div>
          )}
        </div>

        {/* Right: Corridor & Stops Map */}
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0D1424] overflow-hidden relative min-h-[360px]">
          <div className="absolute top-3 left-14 z-[500] rounded-lg border border-slate-700 bg-[#0B1220]/90 px-3 py-1.5 text-xs font-mono text-slate-200 flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-sky-400" />
            {activeRoute
              ? `${activeRoute.code} · ${activeRoute.onlineBusCount}/${activeRoute.busCount} buses live`
              : 'Select Route'}
          </div>
          <LiveMapCanvas
            buses={buses}
            routes={routes}
            heatmapCells={heatmapCells}
            alerts={alerts}
            selectedBusId={null}
            routeFilterId={activeRoute?.id ?? null}
            showStops={true}
            showStartEnd={true}
            showDeviationBuffer={showBuffer}
            showHeatmap={false}
          />
        </div>
      </div>
    </div>
  );
};
