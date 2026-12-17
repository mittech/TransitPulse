import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CheckCheck, RefreshCw } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useTransit } from '../context/TransitContext';
import { PageHeader } from '../components/PageHeader';
import type { AlertItem } from '../types/models';

interface AlertsMetaSummary {
  open: number;
  acknowledged: number;
  resolved: number;
  activeCritical: number;
  activeWarning: number;
}

export const AlertsPage: React.FC = () => {
  const { user, buses, acknowledgeAlert, resolveAlert } = useTransit();
  const [items, setItems] = useState<AlertItem[]>([]);
  const [summary, setSummary] = useState<AlertsMetaSummary>({
    open: 0,
    acknowledged: 0,
    resolved: 0,
    activeCritical: 0,
    activeWarning: 0,
  });
  const [busFilter, setBusFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [resolveTarget, setResolveTarget] = useState<AlertItem | null>(null);
  const [resolveNote, setResolveNote] = useState('Resolved from Operations Console');
  const [reloadTick, setReloadTick] = useState(0);
  const fetchSeqRef = useRef(0);

  const canMutate = user?.role === 'ADMIN' || user?.role === 'OPERATOR';

  const loadAlerts = useCallback(async () => {
    const reqSeq = ++fetchSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (busFilter) params.set('busId', busFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (severityFilter) params.set('severity', severityFilter);
      if (typeFilter) params.set('type', typeFilter);
      if (fromDate) params.set('from', new Date(fromDate).toISOString());
      if (toDate) params.set('to', new Date(toDate).toISOString());

      const res = await apiFetch<{
        data: AlertItem[];
        pagination: { total: number; totalPages: number };
        meta: { summary?: AlertsMetaSummary };
      }>(`/api/v1/alerts?${params.toString()}`);

      if (reqSeq !== fetchSeqRef.current) return;
      setItems(res.data);
      setTotal(res.pagination.total);
      setTotalPages(res.pagination.totalPages);
      if (res.meta.summary) setSummary(res.meta.summary);
    } finally {
      if (reqSeq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [page, busFilter, statusFilter, severityFilter, typeFilter, fromDate, toDate, reloadTick]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  const handleAck = async (id: string) => {
    await acknowledgeAlert(id);
    setReloadTick((t) => t + 1);
  };

  const handleConfirmResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveTarget) return;
    await resolveAlert(resolveTarget.id, resolveNote.trim() || undefined);
    setResolveTarget(null);
    setReloadTick((t) => t + 1);
  };

  return (
    <div className="p-5 space-y-4 overflow-y-auto h-full">
      <PageHeader
        title="Spatial Incidents & Alerts"
        subtitle="Grouped overspeed and PostGIS corridor deviation incidents with occurrence counters, triage, and auto-recovery."
        actions={
          <button
            type="button"
            onClick={() => void loadAlerts()}
            className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
            title="Refresh alerts"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        }
      />

      {/* Severity & Status Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Open Incidents</div>
          <div className="font-mono text-xl font-semibold text-amber-300 tabular-nums mt-1">
            {summary.open}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Acknowledged</div>
          <div className="font-mono text-xl font-semibold text-sky-400 tabular-nums mt-1">
            {summary.acknowledged}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Resolved</div>
          <div className="font-mono text-xl font-semibold text-emerald-400 tabular-nums mt-1">
            {summary.resolved}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Active Critical</div>
          <div className="font-mono text-xl font-semibold text-red-400 tabular-nums mt-1">
            {summary.activeCritical}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-[#0D1424] p-3">
          <div className="text-slate-400">Active Warning</div>
          <div className="font-mono text-xl font-semibold text-amber-400 tabular-nums mt-1">
            {summary.activeWarning}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select
          aria-label="Filter alerts by bus"
          value={busFilter}
          onChange={(e) => {
            setBusFilter(e.target.value);
            setPage(1);
          }}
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
          aria-label="Filter alerts by type"
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="">All Types</option>
          <option value="OVERSPEED">OVERSPEED</option>
          <option value="ROUTE_DEVIATION">ROUTE_DEVIATION</option>
        </select>
        <select
          aria-label="Filter alerts by severity"
          value={severityFilter}
          onChange={(e) => {
            setSeverityFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="">All Severities</option>
          <option value="CRITICAL">CRITICAL</option>
          <option value="WARNING">WARNING</option>
        </select>
        <select
          aria-label="Filter alerts by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="">All Statuses</option>
          <option value="OPEN">OPEN</option>
          <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
          <option value="RESOLVED">RESOLVED</option>
        </select>
        <input
          type="datetime-local"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          aria-label="From date"
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200"
        />
        <input
          type="datetime-local"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          aria-label="To date"
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200"
        />
      </div>

      <div className="rounded-xl border border-slate-800 bg-[#0D1424] overflow-hidden">
        <div
          className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          tabIndex={0}
          role="region"
          aria-label="Alerts table region"
        >
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900/80 text-slate-400 font-mono text-[11px] uppercase">
              <tr>
                <th className="px-4 py-3">First / Last Seen</th>
                <th className="px-4 py-3">Bus</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Severity</th>
                <th className="px-4 py-3">Count</th>
                <th className="px-4 py-3">Peak / Limit</th>
                <th className="px-4 py-3">Message</th>
                <th className="px-4 py-3">Status</th>
                {canMutate && <th className="px-4 py-3 text-right">Triage</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    Loading alerts...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    No alerts match current filter.
                  </td>
                </tr>
              ) : (
                items.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                      <div>
                        {new Date(a.firstSeenAt || a.createdAt).toLocaleTimeString('en-IN')}
                      </div>
                      <div className="text-slate-400">
                        → {new Date(a.lastSeenAt || a.createdAt).toLocaleTimeString('en-IN')}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-sky-300">
                      {a.bus.fleetNumber}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-200">{a.type}</td>
                    <td className="px-4 py-2.5 font-mono">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] border ${
                          a.severity === 'CRITICAL'
                            ? 'bg-red-500/15 text-red-300 border-red-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        {a.severity}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-200">
                      ×{a.occurrenceCount ?? 1}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-300 tabular-nums">
                      {a.measuredValue} / {a.thresholdValue} {a.type === 'OVERSPEED' ? 'km/h' : 'm'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-300 max-w-xs">{a.message}</td>
                    <td className="px-4 py-2.5 font-mono">
                      <span className="text-slate-300">{a.status}</span>
                      {a.autoResolved && (
                        <span className="ml-1.5 text-[9px] px-1 rounded bg-emerald-500/15 text-emerald-300">
                          AUTO
                        </span>
                      )}
                    </td>
                    {canMutate && (
                      <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                        {a.status === 'OPEN' && (
                          <button
                            type="button"
                            onClick={() => void handleAck(a.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-slate-200"
                          >
                            <Check className="w-3 h-3" /> Ack
                          </button>
                        )}
                        {a.status !== 'RESOLVED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setResolveNote('Resolved from Operations Console');
                              setResolveTarget(a);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10"
                          >
                            <CheckCheck className="w-3 h-3" /> Resolve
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
            {total} total incident{total === 1 ? '' : 's'}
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

      {resolveTarget && (
        <div className="fixed inset-0 z-[1000] bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmResolve}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0E1525] p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-semibold text-slate-100">
              Resolve Incident ({resolveTarget.bus.fleetNumber} · {resolveTarget.type})
            </h3>
            <div>
              <label className="block text-slate-400 mb-1">Resolution Note</label>
              <textarea
                rows={3}
                maxLength={500}
                value={resolveNote}
                onChange={(e) => setResolveNote(e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-900 p-2 text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolveTarget(null)}
                className="px-3 py-1.5 rounded border border-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-medium"
              >
                Confirm Resolution
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
