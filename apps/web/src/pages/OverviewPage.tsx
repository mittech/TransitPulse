import React from 'react';
import {
  Activity,
  AlertOctagon,
  Bus,
  CheckCircle2,
  Gauge,
  Hexagon,
  MapPin,
  TrendingUp,
} from 'lucide-react';
import { useTransit } from '../context/TransitContext';
import { LiveMapCanvas } from '../components/LiveMapCanvas';
import { PageHeader } from '../components/PageHeader';

interface OverviewPageProps {
  onNavigateLive: () => void;
  onSelectBusAndGoLive: (busId: string) => void;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  onNavigateLive,
  onSelectBusAndGoLive,
}) => {
  const {
    user,
    overview,
    analyticsSeries,
    buses,
    routes,
    heatmapCells,
    alerts,
    acknowledgeAlert,
  } = useTransit();
  const canAck = user?.role === 'ADMIN' || user?.role === 'OPERATOR';

  const totalCount = overview?.totalBuses ?? buses.length;
  const onlineCount = overview?.onlineBuses ?? buses.filter((b) => b.status === 'ONLINE').length;
  const offlineCount = overview?.offlineBuses ?? totalCount - onlineCount;
  const openAlerts = alerts.filter((a) => a.status !== 'RESOLVED');
  const alertingBusIds = new Set(openAlerts.map((a) => a.busId));
  const healthyOnlineCount = buses.filter(
    (b) => b.status === 'ONLINE' && !alertingBusIds.has(b.busId),
  ).length;
  const alertingOnlineCount = Math.max(0, onlineCount - healthyOnlineCount);

  const avgSpeeds = analyticsSeries.map((b) => b.avgSpeedKmh);
  const minBucketAvg = avgSpeeds.length ? Math.min(...avgSpeeds) : 0;
  const maxBucketAvg = avgSpeeds.length ? Math.max(...avgSpeeds) : 40;
  const bucketSpeedSpan = Math.max(8, maxBucketAvg - minBucketAvg);

  return (
    <div className="p-5 space-y-5 overflow-y-auto h-full">
      <PageHeader
        title="Operations Overview"
        subtitle="Unified fleet health, real telemetry trends, corridor performance, and active incident triage."
      />

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Total Fleet</span>
            <Bus className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {totalCount}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-400">
            {overview?.activeTrips ?? 0} active trips
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Online Buses</span>
            <Activity className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            {onlineCount}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-400 tabular-nums">
            {totalCount ? Math.round((onlineCount / totalCount) * 100) : 0}% availability
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Offline Buses</span>
            <Bus className="w-4 h-4 text-slate-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-300 tabular-nums">
            {offlineCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">TTL &gt; 20s expired</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active Incidents</span>
            <AlertOctagon className="w-4 h-4 text-amber-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-amber-300 tabular-nums">
            {openAlerts.length}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-400">
            {overview?.openAlerts.overspeed ?? 0} speed · {overview?.openAlerts.routeDeviation ?? 0} dev
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Mean Fleet Speed</span>
            <Gauge className="w-4 h-4 text-sky-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {overview?.avgFleetSpeedKmh ?? 0}{' '}
            <span className="text-xs text-slate-400">km/h</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Live online average</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Active H3 Hexes</span>
            <Hexagon className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {heatmapCells.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Res 8 (~0.74 km²)</div>
        </div>
      </div>

      {/* Fleet Health Bar + Real Telemetry Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0D1424] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Fleet Health Distribution</h2>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {totalCount} vehicles
            </span>
          </div>
          <div className="h-3 rounded-full bg-slate-800 overflow-hidden flex">
            {totalCount > 0 && (
              <>
                <div
                  className="bg-emerald-500 transition-all"
                  style={{ width: `${(healthyOnlineCount / totalCount) * 100}%` }}
                  title={`Nominal Online: ${healthyOnlineCount}`}
                />
                <div
                  className="bg-amber-500 transition-all"
                  style={{ width: `${(alertingOnlineCount / totalCount) * 100}%` }}
                  title={`Alerting Online: ${alertingOnlineCount}`}
                />
                <div
                  className="bg-slate-600 transition-all"
                  style={{ width: `${(offlineCount / totalCount) * 100}%` }}
                  title={`Offline: ${offlineCount}`}
                />
              </>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs font-mono pt-1">
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="text-emerald-400 text-[11px]">● Nominal</div>
              <div className="text-sm font-semibold text-slate-100 tabular-nums mt-0.5">
                {healthyOnlineCount}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="text-amber-400 text-[11px]">● Alerting</div>
              <div className="text-sm font-semibold text-slate-100 tabular-nums mt-0.5">
                {alertingOnlineCount}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="text-slate-400 text-[11px]">● Offline</div>
              <div className="text-sm font-semibold text-slate-100 tabular-nums mt-0.5">
                {offlineCount}
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0D1424] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-sky-400" />
                Stored Telemetry Speed & Incident Trend (Last 60m)
              </h2>
              <p className="text-[11px] text-slate-400">
                5-minute buckets aggregated directly from PostgreSQL telemetry_points & alerts
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              {analyticsSeries.length} bucket{analyticsSeries.length === 1 ? '' : 's'}
            </span>
          </div>

          {analyticsSeries.length === 0 ? (
            <div className="h-24 flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
              No historical telemetry buckets recorded in the last 60 minutes yet.
            </div>
          ) : (
            <div className="flex items-end gap-2 h-28 pt-2">
              {analyticsSeries.map((b) => {
                const avgPct = Math.max(
                  20,
                  Math.min(
                    96,
                    Math.round(25 + ((b.avgSpeedKmh - minBucketAvg) / bucketSpeedSpan) * 70),
                  ),
                );
                const alertSum = b.overspeedAlerts + b.deviationAlerts;
                return (
                  <div
                    key={b.bucket}
                    className="flex-1 flex flex-col items-center gap-1 min-w-0 group"
                    title={`${new Date(b.bucket).toLocaleTimeString('en-IN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })} · Avg ${b.avgSpeedKmh} km/h · Max ${b.maxSpeedKmh} km/h · ${b.sampleCount} pts · ${alertSum} alerts`}
                  >
                    <div className="w-full flex items-end justify-center gap-0.5 h-20 bg-slate-900/50 rounded-t px-1 pt-1 relative">
                      <div
                        className="w-full bg-sky-500/75 group-hover:bg-sky-400 rounded-t transition-all"
                        style={{ height: `${avgPct}%` }}
                      />
                      {alertSum > 0 && (
                        <span className="absolute -top-1 right-0.5 text-[9px] font-mono px-1 rounded bg-amber-500 text-slate-950 font-bold">
                          {alertSum}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-slate-400 truncate tabular-nums">
                      {new Date(b.bucket).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Corridor Matrix + Map Preview + Alert Triage */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-800 bg-[#0D1424] overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Corridor Health Matrix</h2>
              <span className="text-[11px] font-mono text-slate-400">Live Synced</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-900/70 text-slate-400 font-mono text-[11px] uppercase">
                  <tr>
                    <th className="px-4 py-2.5">Code</th>
                    <th className="px-4 py-2.5">Corridor</th>
                    <th className="px-4 py-2.5">Length</th>
                    <th className="px-4 py-2.5">Online / Total</th>
                    <th className="px-4 py-2.5">Avg Speed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {(overview?.routeSummaries ?? []).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-200">
                        <span
                          className="inline-block w-2 h-2 rounded-full mr-2"
                          style={{ backgroundColor: r.colorHex }}
                        />
                        {r.code}
                      </td>
                      <td className="px-4 py-2.5 text-slate-300">{r.name}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-400 tabular-nums">
                        {(r.distanceMeters / 1000).toFixed(1)} km
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">
                        <span className="text-emerald-400">{r.onlineBuses}</span>
                        <span className="text-slate-400"> / {r.totalBuses}</span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-300 tabular-nums">
                        {r.avgSpeedKmh} km/h
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0D1424] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-sky-400" /> Live Spatial Preview (Buses + H3 Density)
              </span>
              <button
                type="button"
                onClick={onNavigateLive}
                className="text-xs font-medium text-sky-400 hover:text-sky-300"
              >
                Open Full Live Tracking →
              </button>
            </div>
            <div className="h-96 relative">
              <LiveMapCanvas
                buses={buses}
                routes={routes}
                heatmapCells={heatmapCells}
                alerts={alerts}
                selectedBusId={null}
                onSelectBus={onSelectBusAndGoLive}
                showStops={false}
              />
            </div>
          </div>
        </div>

        <div className="xl:col-span-5 rounded-xl border border-slate-800 bg-[#0D1424] flex flex-col max-h-[680px]">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Active Incident Triage</h2>
            <span className="text-[11px] font-mono text-amber-300">
              {openAlerts.length} Active
            </span>
          </div>
          <div className="p-3 space-y-2.5 overflow-y-auto flex-1">
            {openAlerts.length === 0 ? (
              <div className="py-16 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
                <CheckCircle2 className="w-6 h-6 text-emerald-500/60" />
                No active overspeed or route deviation incidents.
              </div>
            ) : (
              openAlerts.slice(0, 20).map((a) => (
                <div
                  key={a.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          a.severity === 'CRITICAL'
                            ? 'bg-red-500/15 text-red-300 border-red-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        {a.type}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectBusAndGoLive(a.busId)}
                        className="font-mono text-xs font-semibold text-sky-400 hover:underline"
                      >
                        {a.bus.fleetNumber}
                      </button>
                      {a.occurrenceCount > 1 && (
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                          ×{a.occurrenceCount}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                      {new Date(a.lastSeenAt || a.createdAt).toLocaleTimeString('en-IN')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{a.message}</p>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[10px] font-mono text-slate-400">
                      Status: {a.status} · First seen{' '}
                      {new Date(a.firstSeenAt || a.createdAt).toLocaleTimeString('en-IN')}
                    </span>
                    {canAck && a.status === 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => void acknowledgeAlert(a.id)}
                        className="text-[11px] font-medium px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
