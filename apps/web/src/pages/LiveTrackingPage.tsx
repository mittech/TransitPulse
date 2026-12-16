import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bus,
  Crosshair,
  Hexagon,
  Layers,
  Maximize2,
  Minimize2,
  Moon,
  Navigation,
  Search,
  Sun,
} from 'lucide-react';
import { useTransit } from '../context/TransitContext';
import { LiveMapCanvas } from '../components/LiveMapCanvas';
import { BusTelemetryDrawer } from '../components/BusTelemetryDrawer';

interface LiveTrackingPageProps {
  onOpenTripHistory: (busId: string) => void;
}

export const LiveTrackingPage: React.FC<LiveTrackingPageProps> = ({ onOpenTripHistory }) => {
  const {
    user,
    buses,
    routes,
    heatmapCells,
    alerts,
    selectedBusId,
    setSelectedBusId,
    acknowledgeAlert,
  } = useTransit();

  const [search, setSearch] = useState('');
  const [routeFilter, setRouteFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ONLINE' | 'OFFLINE'>('ALL');
  const [showBuses, setShowBuses] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showStops, setShowStops] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [darkTiles, setDarkTiles] = useState(true);
  const [autoFollow, setAutoFollow] = useState(false);
  const [fitFleetTrigger, setFitFleetTrigger] = useState(0);
  const [centerOnBusId, setCenterOnBusId] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const canAck = user?.role === 'ADMIN' || user?.role === 'OPERATOR';

  const filteredBuses = useMemo(() => {
    return buses.filter((b) => {
      if (routeFilter && b.routeId !== routeFilter) return false;
      if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;
      if (
        search &&
        !b.fleetNumber.toLowerCase().includes(search.toLowerCase()) &&
        !(b.routeCode || '').toLowerCase().includes(search.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [buses, routeFilter, statusFilter, search]);

  const selectedBus = useMemo(
    () => buses.find((b) => b.busId === selectedBusId) ?? null,
    [buses, selectedBusId],
  );

  const openAlerts = useMemo(
    () => alerts.filter((a) => a.status !== 'RESOLVED').slice(0, 12),
    [alerts],
  );

  const handleSelectBus = (busId: string) => {
    setSelectedBusId(busId);
    setCenterOnBusId(busId);
  };

  const toggleFullscreen = () => {
    if (!rootRef.current) return;
    if (!document.fullscreenElement) {
      void rootRef.current
        .requestFullscreen()
        .then(() => setIsFullscreen(true))
        .catch(() => {});
    } else {
      void document
        .exitFullscreen()
        .then(() => setIsFullscreen(false))
        .catch(() => {});
    }
  };

  return (
    <div ref={rootRef} className="flex h-full overflow-hidden relative bg-[#080D17]">
      {/* Main Interactive Map Area */}
      <div className="flex-1 relative h-full">
        <LiveMapCanvas
          buses={filteredBuses}
          routes={routes}
          heatmapCells={heatmapCells}
          alerts={alerts}
          selectedBusId={selectedBusId}
          onSelectBus={handleSelectBus}
          showBuses={showBuses}
          showRoutes={showRoutes}
          showStops={showStops}
          showHeatmap={showHeatmap}
          darkTiles={darkTiles}
          routeFilterId={routeFilter || null}
          centerOnBusId={centerOnBusId}
          autoFollowSelected={autoFollow}
          fitFleetTrigger={fitFleetTrigger}
        />

        {/* Floating Top-Left Filter & Map Action Bar */}
        <div className="absolute top-2 sm:top-3 left-12 right-2 sm:left-14 sm:right-auto z-[500] flex flex-wrap items-center gap-1.5 sm:gap-2 bg-[#0B1220]/95 backdrop-blur border border-slate-700/80 rounded-xl px-2.5 sm:px-3 py-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search bus or route..."
              aria-label="Search bus or route"
              className="bg-slate-900 border border-slate-700 rounded-lg pl-8 pr-2.5 py-1 text-xs text-slate-100 w-40 sm:w-44 focus:outline-none focus:border-sky-500"
            />
          </div>

          <select
            value={routeFilter}
            onChange={(e) => setRouteFilter(e.target.value)}
            aria-label="Filter by route"
            className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-200 focus:outline-none"
          >
            <option value="">All 5 Corridors</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code}
              </option>
            ))}
          </select>

          <div className="flex rounded-lg border border-slate-700 overflow-hidden text-[11px] font-mono">
            {(['ALL', 'ONLINE', 'OFFLINE'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 ${
                  statusFilter === st
                    ? 'bg-sky-700 text-white'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFitFleetTrigger((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-1 text-[11px] font-mono text-slate-200"
            title="Fit map to visible fleet"
          >
            <Crosshair className="w-3.5 h-3.5 text-sky-400" /> Fit Fleet
          </button>

          {selectedBus && (
            <button
              type="button"
              onClick={() => setAutoFollow((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-mono ${
                autoFollow
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
              title="Auto-follow selected bus"
            >
              <Navigation className="w-3.5 h-3.5" /> {autoFollow ? 'Following' : 'Follow'}
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Floating Bottom-Left Map Layers & H3 Density Legend */}
        <div className="absolute bottom-7 sm:bottom-4 left-2 sm:left-4 z-[500] bg-[#0B1220]/95 backdrop-blur border border-slate-700/80 rounded-xl p-2.5 sm:p-3 space-y-2 text-xs max-w-[260px] sm:max-w-xs max-h-[42vh] overflow-y-auto shadow-xl">
          <div className="flex items-center justify-between gap-4 text-[11px] font-mono uppercase text-slate-400">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-400" /> Layers
            </span>
            <button
              type="button"
              onClick={() => setDarkTiles((v) => !v)}
              aria-pressed={darkTiles}
              title={
                darkTiles
                  ? 'Switch to light OpenStreetMap tiles'
                  : 'Switch to dark control-room map tiles'
              }
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200 hover:border-sky-500/60 hover:text-sky-300"
            >
              {darkTiles ? (
                <Moon className="w-3.5 h-3.5 text-sky-400" />
              ) : (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              )}
              {darkTiles ? 'Dark' : 'OSM'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <label className="flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={showBuses}
                onChange={(e) => setShowBuses(e.target.checked)}
              />
              Live Buses
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={showHeatmap}
                onChange={(e) => setShowHeatmap(e.target.checked)}
              />
              H3 Heatmap
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={showRoutes}
                onChange={(e) => setShowRoutes(e.target.checked)}
              />
              Corridors
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={showStops}
                onChange={(e) => setShowStops(e.target.checked)}
              />
              Stops
            </label>
          </div>

          {/* Marker & H3 Density Legend */}
          <div className="pt-2 border-t border-slate-800 space-y-1.5 text-[10px] font-mono">
            <div className="flex items-center justify-between text-slate-400">
              <span className="flex items-center gap-1">
                <Hexagon className="w-3 h-3 text-sky-400" /> H3 Res-8 Density
              </span>
              <span>{heatmapCells.length} cells</span>
            </div>
            <div className="flex items-center gap-2 text-slate-300">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#0EA5E9]/70 border border-[#38BDF8]" />{' '}
                1
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#F59E0B]/75 border border-[#FBBF24]" />{' '}
                2
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#F43F5E]/80 border border-[#FB7185]" />{' '}
                3+ buses
              </span>
            </div>
            <div className="flex items-center gap-2.5 text-slate-400 pt-0.5">
              <span>
                <span className="text-emerald-400">●</span> Online
              </span>
              <span>
                <span className="text-amber-400">●</span> SPD
              </span>
              <span>
                <span className="text-rose-400">●</span> DEV
              </span>
              <span>
                <span className="text-slate-400">●</span> Offline
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Telemetry Slide-Over Drawer (when bus selected) */}
      {selectedBus && (
        <BusTelemetryDrawer
          bus={selectedBus}
          onClose={() => {
            setSelectedBusId(null);
            setAutoFollow(false);
          }}
          onOpenTripHistory={onOpenTripHistory}
        />
      )}

      {/* Right Docked Alert & Fleet Triage Rail */}
      <div className="w-80 border-l border-slate-800 bg-[#0B1220] hidden xl:flex flex-col h-full">
        <div className="p-3 border-b border-slate-800">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> Active Incidents (
              {openAlerts.length})
            </span>
          </div>
          <div className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
            {openAlerts.length === 0 ? (
              <div className="text-[11px] text-slate-400 py-2">All corridors nominal.</div>
            ) : (
              openAlerts.map((a) => (
                <div
                  key={a.id}
                  className="rounded border border-slate-800 bg-slate-900/70 p-2 text-[11px] space-y-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => handleSelectBus(a.busId)}
                      className="font-mono font-semibold text-sky-400 hover:underline"
                    >
                      {a.bus.fleetNumber}
                    </button>
                    <div className="flex items-center gap-1">
                      {a.occurrenceCount > 1 && (
                        <span className="font-mono text-[10px] px-1 rounded bg-slate-800 text-slate-300">
                          ×{a.occurrenceCount}
                        </span>
                      )}
                      <span
                        className={
                          a.severity === 'CRITICAL'
                            ? 'text-red-400 font-mono'
                            : 'text-amber-400 font-mono'
                        }
                      >
                        {a.type}
                      </span>
                    </div>
                  </div>
                  <div className="text-slate-300 leading-snug">{a.message}</div>
                  {canAck && a.status === 'OPEN' && (
                    <button
                      type="button"
                      onClick={() => void acknowledgeAlert(a.id)}
                      className="text-[10px] px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                    >
                      Acknowledge
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="px-3 py-2 border-b border-slate-800 text-xs font-semibold text-slate-200 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Bus className="w-3.5 h-3.5 text-emerald-400" /> Fleet Strip ({filteredBuses.length})
          </span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {filteredBuses.map((b) => (
            <button
              key={b.busId}
              type="button"
              onClick={() => handleSelectBus(b.busId)}
              className={`w-full text-left px-3 py-2.5 hover:bg-slate-800/40 transition-colors flex items-center justify-between ${
                selectedBusId === b.busId ? 'bg-sky-500/10 border-l-2 border-sky-500' : ''
              }`}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      b.status === 'ONLINE' ? 'bg-emerald-400' : 'bg-slate-500'
                    }`}
                  />
                  <span className="font-mono text-xs font-semibold text-slate-200">
                    {b.fleetNumber}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                  {b.routeCode || 'No route'}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums">
                <div className="text-xs text-slate-200">{b.speedKmh.toFixed(0)} km/h</div>
                <div className="text-[10px] text-slate-400">{b.status}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
