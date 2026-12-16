import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, ArrowUpDown, Edit2, Plus, RefreshCw, X } from 'lucide-react';
import { apiFetch, fetchAllBuses } from '../api/client';
import { useTransit } from '../context/TransitContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/PageHeader';
import type { BusItem } from '../types/models';

type SortField = 'fleetNumber' | 'status' | 'connectivity';

export const FleetPage: React.FC = () => {
  const { user, buses: liveBuses, routes, refreshAllSnapshots } = useTransit();
  const [buses, setBuses] = useState<BusItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  const [connFilter, setConnFilter] = useState<'ALL' | 'ONLINE' | 'OFFLINE'>('ALL');
  const [sortField, setSortField] = useState<SortField>('fleetNumber');
  const [sortAsc, setSortAsc] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [detailBus, setDetailBus] = useState<BusItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BusItem | null>(null);
  const [retireTarget, setRetireTarget] = useState<BusItem | null>(null);
  const [retireBusy, setRetireBusy] = useState(false);
  const [form, setForm] = useState({
    fleetNumber: '',
    registrationPlate: '',
    model: 'BYD K9 Electric Sim',
    capacity: 45,
    assignedRouteId: '',
    operationalStatus: 'ACTIVE',
  });
  const [error, setError] = useState<string | null>(null);

  const canWrite = user?.role === 'ADMIN' || user?.role === 'OPERATOR';
  const isAdmin = user?.role === 'ADMIN';

  const loadFleet = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAllBuses<BusItem>();
      setBuses(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFleet();
  }, [loadFleet]);

  // Overlay live Socket.IO connectivity & speed from TransitContext so FleetPage never diverges from header/overview
  const mergedBuses = useMemo(() => {
    const liveMap = new Map(liveBuses.map((b) => [b.busId, b]));
    return buses.map((b) => {
      const live = liveMap.get(b.id);
      if (!live) return b;
      return {
        ...b,
        connectivityStatus: b.operationalStatus === 'RETIRED' ? 'OFFLINE' : live.status,
        lastSpeedKmh: live.speedKmh,
        lastSeenAt: live.lastSeenAt || b.lastSeenAt,
      };
    });
  }, [buses, liveBuses]);

  const summary = useMemo(() => {
    const active = mergedBuses.filter((b) => b.operationalStatus !== 'RETIRED');
    return {
      total: active.length,
      online: active.filter((b) => b.connectivityStatus === 'ONLINE').length,
      offline: active.filter((b) => b.connectivityStatus === 'OFFLINE').length,
      maintenance: active.filter((b) => b.operationalStatus === 'MAINTENANCE').length,
    };
  }, [mergedBuses]);

  const filtered = useMemo(() => {
    const list = mergedBuses.filter((b) => {
      if (routeFilter && b.assignedRouteId !== routeFilter) return false;
      if (connFilter !== 'ALL' && b.connectivityStatus !== connFilter) return false;
      if (
        search &&
        !b.fleetNumber.toLowerCase().includes(search.toLowerCase()) &&
        !b.registrationPlate.toLowerCase().includes(search.toLowerCase()) &&
        !(b.assignedRoute?.code || '').toLowerCase().includes(search.toLowerCase())
      ) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      let cmp: number;
      if (sortField === 'fleetNumber') cmp = a.fleetNumber.localeCompare(b.fleetNumber);
      else if (sortField === 'status') cmp = a.operationalStatus.localeCompare(b.operationalStatus);
      else cmp = a.connectivityStatus.localeCompare(b.connectivityStatus);
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [mergedBuses, routeFilter, connFilter, search, sortField, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = filtered.slice((page - 1) * pageSize, page * pageSize);

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc((v) => !v);
    else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setForm({
      fleetNumber: `BUS-TP-${String(buses.length + 1).padStart(3, '0')}`,
      registrationPlate: `GJ-01-SIM-${1100 + buses.length + 1}`,
      model: 'BYD K9 Electric Sim',
      capacity: 45,
      assignedRouteId: routes[0]?.id ?? '',
      operationalStatus: 'ACTIVE',
    });
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (bus: BusItem) => {
    setEditing(bus);
    setForm({
      fleetNumber: bus.fleetNumber,
      registrationPlate: bus.registrationPlate,
      model: bus.model,
      capacity: bus.capacity,
      assignedRouteId: bus.assignedRouteId ?? '',
      operationalStatus: bus.operationalStatus,
    });
    setError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.fleetNumber.trim().length < 3 || form.registrationPlate.trim().length < 4) {
      setError('Fleet number and registration plate must meet minimum length.');
      return;
    }
    try {
      const payload = {
        fleetNumber: form.fleetNumber.trim(),
        registrationPlate: form.registrationPlate.trim(),
        model: form.model.trim(),
        capacity: Number(form.capacity),
        assignedRouteId: form.assignedRouteId || null,
        operationalStatus: form.operationalStatus,
      };
      if (editing) {
        await apiFetch(`/api/v1/buses/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/v1/buses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await Promise.all([loadFleet(), refreshAllSnapshots()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save bus');
    }
  };

  const confirmRetire = async () => {
    if (!retireTarget) return;
    setRetireBusy(true);
    try {
      await apiFetch(`/api/v1/buses/${retireTarget.id}`, { method: 'DELETE' });
      setRetireTarget(null);
      await Promise.all([loadFleet(), refreshAllSnapshots()]);
    } finally {
      setRetireBusy(false);
    }
  };

  return (
    <div className="p-5 space-y-4 overflow-y-auto h-full">
      <PageHeader
        title="Fleet Management"
        subtitle="Simulated Ahmedabad transit fleet inventory, live connectivity, and route assignments."
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadFleet()}
              className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
              title="Refresh fleet"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            {canWrite && (
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 px-3 py-1.5 text-xs font-medium text-white"
              >
                <Plus className="w-3.5 h-3.5" /> Add Bus
              </button>
            )}
          </>
        }
      />

      {/* Summary Counts */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Active Fleet</div>
          <div className="font-mono text-xl font-semibold text-slate-100 tabular-nums mt-1">
            {summary.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Online</div>
          <div className="font-mono text-xl font-semibold text-emerald-400 tabular-nums mt-1">
            {summary.online}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Offline</div>
          <div className="font-mono text-xl font-semibold text-slate-300 tabular-nums mt-1">
            {summary.offline}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Maintenance</div>
          <div className="font-mono text-xl font-semibold text-amber-300 tabular-nums mt-1">
            {summary.maintenance}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input
          type="text"
          aria-label="Search buses"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search fleet #, plate, or route..."
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 w-56 focus:outline-none focus:border-sky-500"
        />
        <select
          aria-label="Filter fleet by route"
          value={routeFilter}
          onChange={(e) => {
            setRouteFilter(e.target.value);
            setPage(1);
          }}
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
          aria-label="Filter fleet by connectivity"
          value={connFilter}
          onChange={(e) => {
            setConnFilter(e.target.value as 'ALL' | 'ONLINE' | 'OFFLINE');
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="ALL">All Connectivity</option>
          <option value="ONLINE">ONLINE</option>
          <option value="OFFLINE">OFFLINE</option>
        </select>
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0D1424] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900/80 text-slate-400 font-mono text-[11px] uppercase">
              <tr>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('fleetNumber')}
                    className="inline-flex items-center gap-1 hover:text-slate-200"
                  >
                    Fleet # <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Plate (Sim)</th>
                <th className="px-4 py-3">Model</th>
                <th className="px-4 py-3">Route</th>
                <th className="px-4 py-3">Device</th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('status')}
                    className="inline-flex items-center gap-1 hover:text-slate-200"
                  >
                    Status <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('connectivity')}
                    className="inline-flex items-center gap-1 hover:text-slate-200"
                  >
                    Connectivity <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                {canWrite && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    Loading fleet...
                  </td>
                </tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                    No buses match current filter criteria.
                  </td>
                </tr>
              ) : (
                paginated.map((b) => (
                  <tr
                    key={b.id}
                    onClick={() => setDetailBus(b)}
                    className="hover:bg-slate-800/35 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-mono font-semibold text-sky-300">
                      {b.fleetNumber}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">{b.registrationPlate}</td>
                    <td className="px-4 py-2.5 text-slate-300">{b.model}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">
                      {b.assignedRoute ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: b.assignedRoute.colorHex }}
                          />
                          {b.assignedRoute.code}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">
                      {b.device?.deviceUid ?? 'Unbound'}
                    </td>
                    <td className="px-4 py-2.5 font-mono">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] border ${
                          b.operationalStatus === 'ACTIVE'
                            ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                            : b.operationalStatus === 'MAINTENANCE'
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                              : 'bg-slate-700/40 text-slate-400 border-slate-600/40'
                        }`}
                      >
                        {b.operationalStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono">
                      <span
                        className={
                          b.connectivityStatus === 'ONLINE' ? 'text-emerald-400' : 'text-slate-400'
                        }
                      >
                        ● {b.connectivityStatus}
                      </span>
                    </td>
                    {canWrite && (
                      <td
                        className="px-4 py-2.5 text-right space-x-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openEdit(b)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-slate-300"
                        >
                          <Edit2 className="w-3 h-3" /> Edit
                        </button>
                        {isAdmin && b.operationalStatus !== 'RETIRED' && (
                          <button
                            type="button"
                            onClick={() => setRetireTarget(b)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/30 hover:bg-red-500/10 text-red-300"
                          >
                            <Archive className="w-3 h-3" /> Retire
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-4 py-2.5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400 font-mono">
          <span>
            Showing {paginated.length} of {filtered.length} buses
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-2.5 py-1 rounded border border-slate-700 disabled:opacity-40 hover:bg-slate-800"
            >
              Prev
            </button>
            <span>
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="px-2.5 py-1 rounded border border-slate-700 disabled:opacity-40 hover:bg-slate-800"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Bus Detail Slide-Over */}
      {detailBus && (
        <div className="fixed inset-y-0 right-0 z-[1000] w-80 bg-[#0D1424] border-l border-slate-800 p-4 flex flex-col gap-3 text-xs shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <div className="font-mono font-semibold text-sm text-slate-100">
                {detailBus.fleetNumber}
              </div>
              <div className="font-mono text-slate-400">{detailBus.registrationPlate}</div>
            </div>
            <button
              type="button"
              onClick={() => setDetailBus(null)}
              className="p-1 rounded hover:bg-slate-800 text-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="space-y-2 font-mono">
            <div className="flex justify-between">
              <span className="text-slate-400">Model</span>
              <span className="text-slate-200">{detailBus.model}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Capacity</span>
              <span className="text-slate-200">{detailBus.capacity} seats</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Route</span>
              <span className="text-slate-200">
                {detailBus.assignedRoute?.code ?? 'Unassigned'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Device</span>
              <span className="text-slate-200">{detailBus.device?.deviceUid ?? 'Unbound'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Connectivity</span>
              <span
                className={
                  detailBus.connectivityStatus === 'ONLINE' ? 'text-emerald-400' : 'text-slate-400'
                }
              >
                {detailBus.connectivityStatus}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Last Speed</span>
              <span className="text-slate-200">
                {detailBus.lastSpeedKmh !== null
                  ? `${detailBus.lastSpeedKmh.toFixed(1)} km/h`
                  : '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Last Seen</span>
              <span className="text-slate-200">
                {detailBus.lastSeenAt
                  ? new Date(detailBus.lastSeenAt).toLocaleTimeString('en-IN')
                  : 'Never'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Create/Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-[1000] bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0E1525] p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-semibold text-slate-100">
              {editing ? `Edit ${editing.fleetNumber}` : 'Register Simulated Bus'}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="bus-fleet-number" className="block text-slate-400 mb-1">
                  Fleet Number
                </label>
                <input
                  id="bus-fleet-number"
                  name="fleetNumber"
                  required
                  minLength={3}
                  value={form.fleetNumber}
                  onChange={(e) => setForm({ ...form, fleetNumber: e.target.value })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="bus-plate" className="block text-slate-400 mb-1">
                  Registration Plate
                </label>
                <input
                  id="bus-plate"
                  name="registrationPlate"
                  required
                  minLength={4}
                  value={form.registrationPlate}
                  onChange={(e) => setForm({ ...form, registrationPlate: e.target.value })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="bus-model" className="block text-slate-400 mb-1">
                  Model
                </label>
                <input
                  id="bus-model"
                  name="model"
                  required
                  minLength={2}
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="bus-capacity" className="block text-slate-400 mb-1">
                  Capacity
                </label>
                <input
                  id="bus-capacity"
                  name="capacity"
                  type="number"
                  min={10}
                  max={150}
                  value={form.capacity}
                  onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="bus-route" className="block text-slate-400 mb-1">
                  Assigned Route
                </label>
                <select
                  id="bus-route"
                  name="assignedRouteId"
                  value={form.assignedRouteId}
                  onChange={(e) => setForm({ ...form, assignedRouteId: e.target.value })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                >
                  <option value="">Unassigned</option>
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="bus-status" className="block text-slate-400 mb-1">
                  Operational Status
                </label>
                <select
                  id="bus-status"
                  name="operationalStatus"
                  value={form.operationalStatus}
                  onChange={(e) => setForm({ ...form, operationalStatus: e.target.value })}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="MAINTENANCE">MAINTENANCE</option>
                  <option value="RETIRED">RETIRED</option>
                </select>
              </div>
            </div>
            {error && <div className="text-red-400">{error}</div>}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3 py-1.5 rounded border border-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-sky-700 hover:bg-sky-800 text-white font-medium"
              >
                Save Bus
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(retireTarget)}
        title={`Retire ${retireTarget?.fleetNumber ?? ''}?`}
        message="Retiring marks this bus as RETIRED and excludes it from live tracking while preserving all historical trips, telemetry, and alerts."
        confirmLabel="Retire Bus"
        tone="danger"
        busy={retireBusy}
        onConfirm={() => void confirmRetire()}
        onCancel={() => setRetireTarget(null)}
      />
    </div>
  );
};
