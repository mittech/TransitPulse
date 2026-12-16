import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Copy, KeyRound, Plus, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { apiFetch, fetchAllBuses } from '../api/client';
import { useTransit } from '../context/TransitContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/PageHeader';
import type { BusItem, DeviceItem } from '../types/models';

export const DevicesPage: React.FC = () => {
  const { user } = useTransit();
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [buses, setBuses] = useState<BusItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED'>(
    'ALL',
  );
  const [sortAsc, setSortAsc] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [detailDevice, setDetailDevice] = useState<DeviceItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newUid, setNewUid] = useState('');
  const [newBusId, setNewBusId] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [revealedCred, setRevealedCred] = useState<{ deviceUid: string; apiKey: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  const [confirmAction, setConfirmAction] = useState<{
    kind: 'rotate' | 'suspend' | 'activate';
    device: DeviceItem;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const isAdmin = user?.role === 'ADMIN';

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [devRes, allBuses] = await Promise.all([
        apiFetch<{ data: DeviceItem[] }>('/api/v1/devices'),
        fetchAllBuses<BusItem>(),
      ]);
      setDevices(devRes.data);
      setBuses(allBuses);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const summary = useMemo(
    () => ({
      total: devices.length,
      active: devices.filter((d) => d.status === 'ACTIVE').length,
      suspended: devices.filter((d) => d.status !== 'ACTIVE').length,
      bound: devices.filter((d) => Boolean(d.busId)).length,
    }),
    [devices],
  );

  const filtered = useMemo(() => {
    const list = devices.filter((d) => {
      if (statusFilter !== 'ALL' && d.status !== statusFilter) return false;
      if (
        search &&
        !d.deviceUid.toLowerCase().includes(search.toLowerCase()) &&
        !(d.bus?.fleetNumber || '').toLowerCase().includes(search.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    list.sort((a, b) =>
      sortAsc ? a.deviceUid.localeCompare(b.deviceUid) : b.deviceUid.localeCompare(a.deviceUid),
    );
    return list;
  }, [devices, statusFilter, search, sortAsc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = filtered.slice((page - 1) * pageSize, page * pageSize);

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (newUid.trim().length < 3) {
      setCreateError('Device UID must be at least 3 characters.');
      return;
    }
    try {
      const res = await apiFetch<{ data: { deviceUid: string; apiKey: string } }>(
        '/api/v1/devices',
        {
          method: 'POST',
          body: JSON.stringify({
            deviceUid: newUid.trim(),
            busId: newBusId || null,
          }),
        },
      );
      setCreateOpen(false);
      setRevealedCred({ deviceUid: res.data.deviceUid, apiKey: res.data.apiKey });
      setCopied(false);
      await loadData();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Provisioning failed');
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    setActionBusy(true);
    try {
      if (confirmAction.kind === 'rotate') {
        const res = await apiFetch<{ data: { deviceUid: string; apiKey: string } }>(
          `/api/v1/devices/${confirmAction.device.id}/rotate-key`,
          { method: 'POST' },
        );
        setRevealedCred({ deviceUid: res.data.deviceUid, apiKey: res.data.apiKey });
        setCopied(false);
      } else {
        const nextStatus = confirmAction.kind === 'suspend' ? 'SUSPENDED' : 'ACTIVE';
        await apiFetch(`/api/v1/devices/${confirmAction.device.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        });
      }
      setConfirmAction(null);
      await loadData();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="p-5 space-y-4 overflow-y-auto h-full">
      <PageHeader
        title="GPS Device Management"
        subtitle="Simulated hardware credentials, 1:1 vehicle bindings, and one-time API key rotation."
        actions={
          <>
            <button
              type="button"
              onClick={() => void loadData()}
              className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
              title="Refresh devices"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setNewUid(`DEV-AHM-${String(devices.length + 1).padStart(3, '0')}`);
                  setNewBusId('');
                  setCreateError(null);
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-600 px-3 py-1.5 text-xs font-medium text-white"
              >
                <Plus className="w-3.5 h-3.5" /> Provision Device
              </button>
            )}
          </>
        }
      />

      {/* Summary Counts */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Total Devices</div>
          <div className="font-mono text-xl font-semibold text-slate-100 tabular-nums mt-1">
            {summary.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Active Keys</div>
          <div className="font-mono text-xl font-semibold text-emerald-400 tabular-nums mt-1">
            {summary.active}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Bound to Bus</div>
          <div className="font-mono text-xl font-semibold text-sky-400 tabular-nums mt-1">
            {summary.bound}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Suspended / Revoked</div>
          <div className="font-mono text-xl font-semibold text-amber-300 tabular-nums mt-1">
            {summary.suspended}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input
          type="text"
          aria-label="Search device UID or bus"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search device UID or bus..."
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 w-56 focus:outline-none focus:border-sky-500"
        />
        <select
          aria-label="Filter devices by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED');
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="ALL">All Statuses</option>
          <option value="ACTIVE">ACTIVE</option>
          <option value="SUSPENDED">SUSPENDED</option>
          <option value="REVOKED">REVOKED</option>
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
                    onClick={() => setSortAsc((v) => !v)}
                    className="inline-flex items-center gap-1 hover:text-slate-200"
                  >
                    Device UID <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="px-4 py-3">Key Prefix</th>
                <th className="px-4 py-3">Bound Bus</th>
                <th className="px-4 py-3">Firmware</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Last Heartbeat</th>
                {isAdmin && <th className="px-4 py-3 text-right">Security Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    Loading GPS devices...
                  </td>
                </tr>
              ) : paginated.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    No devices match current filter.
                  </td>
                </tr>
              ) : (
                paginated.map((d) => (
                  <tr
                    key={d.id}
                    onClick={() => setDetailDevice(d)}
                    className="hover:bg-slate-800/35 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-100">
                      {d.deviceUid}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">{d.apiKeyPrefix}••••</td>
                    <td className="px-4 py-2.5 font-mono text-sky-300">
                      {d.bus?.fleetNumber ?? 'Unbound'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">{d.firmwareVersion}</td>
                    <td className="px-4 py-2.5 font-mono">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] border ${
                          d.status === 'ACTIVE'
                            ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                            : d.status === 'SUSPENDED'
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                              : 'bg-red-500/10 text-red-300 border-red-500/30'
                        }`}
                      >
                        {d.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-400 tabular-nums">
                      {d.lastHeartbeatAt
                        ? new Date(d.lastHeartbeatAt).toLocaleTimeString('en-IN')
                        : 'Never'}
                    </td>
                    {isAdmin && (
                      <td
                        className="px-4 py-2.5 text-right space-x-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ kind: 'rotate', device: d })}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-slate-200"
                        >
                          <KeyRound className="w-3 h-3 text-amber-400" /> Rotate Key
                        </button>
                        {d.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => setConfirmAction({ kind: 'suspend', device: d })}
                            className="px-2 py-1 rounded border border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                          >
                            Suspend
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmAction({ kind: 'activate', device: d })}
                            className="px-2 py-1 rounded border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10"
                          >
                            Activate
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

        <div className="px-4 py-2.5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400 font-mono">
          <span>
            Showing {paginated.length} of {filtered.length} devices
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

      {/* Device Details Drawer */}
      {detailDevice && (
        <div className="fixed inset-y-0 right-0 z-[1000] w-80 bg-[#0D1424] border-l border-slate-800 p-4 flex flex-col gap-3 text-xs shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <div className="font-mono font-semibold text-sm text-slate-100">
                {detailDevice.deviceUid}
              </div>
              <div className="font-mono text-slate-400">{detailDevice.apiKeyPrefix}••••</div>
            </div>
            <button
              type="button"
              onClick={() => setDetailDevice(null)}
              className="p-1 rounded hover:bg-slate-800 text-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="space-y-2 font-mono">
            <div className="flex justify-between">
              <span className="text-slate-400">Status</span>
              <span className="text-slate-200">{detailDevice.status}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Bound Bus</span>
              <span className="text-sky-300">{detailDevice.bus?.fleetNumber ?? 'Unbound'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Firmware</span>
              <span className="text-slate-200">{detailDevice.firmwareVersion}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Last Heartbeat</span>
              <span className="text-slate-200">
                {detailDevice.lastHeartbeatAt
                  ? new Date(detailDevice.lastHeartbeatAt).toLocaleString('en-IN')
                  : 'Never'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Provision Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-[1000] bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleProvision}
            className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#0E1525] p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-semibold text-slate-100">Provision GPS Device</h3>
            <div>
              <label htmlFor="device-uid" className="block text-slate-400 mb-1">
                Device UID
              </label>
              <input
                id="device-uid"
                name="deviceUid"
                required
                minLength={3}
                value={newUid}
                onChange={(e) => setNewUid(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100 font-mono"
              />
            </div>
            <div>
              <label htmlFor="device-bus-bind" className="block text-slate-400 mb-1">
                Bind to Bus (optional)
              </label>
              <select
                id="device-bus-bind"
                name="busId"
                value={newBusId}
                onChange={(e) => setNewBusId(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                <option value="">Unbound</option>
                {buses
                  .filter((b) => !b.device && b.operationalStatus !== 'RETIRED')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.fleetNumber}
                    </option>
                  ))}
              </select>
            </div>
            {createError && <div className="text-red-400">{createError}</div>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-3 py-1.5 rounded border border-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-sky-700 hover:bg-sky-600 text-white font-medium"
              >
                Generate Key
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmation Dialog for Key Rotation / Suspension */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === 'rotate'
            ? `Rotate API Key for ${confirmAction.device.deviceUid}?`
            : confirmAction?.kind === 'suspend'
              ? `Suspend ${confirmAction.device.deviceUid}?`
              : `Activate ${confirmAction?.device.deviceUid ?? ''}?`
        }
        message={
          confirmAction?.kind === 'rotate'
            ? 'Rotating the key immediately invalidates the prior key and clears Redis auth cache. Simulated/hardware devices using the old key will receive 401 Unauthorized.'
            : confirmAction?.kind === 'suspend'
              ? 'Suspending this device immediately rejects its GPS telemetry ingestion until reactivated.'
              : 'Reactivating allows this device to resume authenticated GPS telemetry ingestion.'
        }
        confirmLabel={
          confirmAction?.kind === 'rotate'
            ? 'Rotate Key'
            : confirmAction?.kind === 'suspend'
              ? 'Suspend Device'
              : 'Activate Device'
        }
        tone={confirmAction?.kind === 'activate' ? 'warning' : 'danger'}
        busy={actionBusy}
        onConfirm={() => void executeConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      {revealedCred && (
        <div className="fixed inset-0 z-[1100] bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-xl border border-amber-500/40 bg-[#0E1525] p-5 space-y-4 text-xs">
            <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
              <ShieldAlert className="w-5 h-5" /> One-Time Device Credential
            </div>
            <p className="text-slate-300">
              Store this API key securely now. Only a salted HMAC hash is stored in PostgreSQL; this
              plaintext key cannot be viewed again after closing.
            </p>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono space-y-1.5">
              <div>
                <span className="text-slate-500">X-Device-Id: </span>
                <span className="text-slate-100">{revealedCred.deviceUid}</span>
              </div>
              <div className="break-all">
                <span className="text-slate-500">X-Device-Key: </span>
                <span className="text-emerald-300">{revealedCred.apiKey}</span>
              </div>
            </div>
            <div className="flex justify-between items-center">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(revealedCred.apiKey);
                  setCopied(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
              >
                <Copy className="w-3.5 h-3.5" /> {copied ? 'Copied!' : 'Copy Key'}
              </button>
              <button
                type="button"
                onClick={() => setRevealedCred(null)}
                className="px-4 py-1.5 rounded bg-sky-700 hover:bg-sky-600 text-white font-medium"
              >
                I Have Stored It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
