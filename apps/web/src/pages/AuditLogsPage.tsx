import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { apiFetch } from '../api/client';
import { PageHeader } from '../components/PageHeader';
import type { AuditLogItem } from '../types/models';

export const AuditLogsPage: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [actionFilter, setActionFilter] = useState('');
  const [resourceFilter, setResourceFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);
  const [loading, setLoading] = useState(true);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (actionFilter.trim()) params.set('action', actionFilter.trim());
      if (resourceFilter) params.set('resourceType', resourceFilter);
      if (fromDate) params.set('from', new Date(fromDate).toISOString());
      if (toDate) params.set('to', new Date(toDate).toISOString());

      const res = await apiFetch<{
        data: AuditLogItem[];
        pagination: { total: number; totalPages: number };
      }>(`/api/v1/audit-logs?${params.toString()}`);

      setLogs(res.data);
      setTotal(res.pagination.total);
      setTotalPages(res.pagination.totalPages);
    } finally {
      setLoading(false);
    }
  }, [page, actionFilter, resourceFilter, fromDate, toDate]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  return (
    <div className="p-5 space-y-4 overflow-y-auto h-full">
      <PageHeader
        title="Security & Mutation Audit Logs"
        subtitle="Immutable administrative and authentication trail (ADMIN only). Secrets and credentials are strictly redacted."
        actions={
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 p-1.5 text-slate-300"
            title="Refresh audit logs"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input
          type="text"
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(1);
          }}
          placeholder="Filter action (e.g. AUTH, DEVICE, BUS)..."
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 w-60"
        />
        <select
          aria-label="Filter by resource type"
          value={resourceFilter}
          onChange={(e) => {
            setResourceFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200"
        >
          <option value="">All Resources</option>
          <option value="auth">auth</option>
          <option value="bus">bus</option>
          <option value="gps_device">gps_device</option>
          <option value="route">route</option>
          <option value="alert">alert</option>
          <option value="user">user</option>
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
          tabIndex={0}
          role="region"
          aria-label="Audit logs table"
          className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        >
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900/80 text-slate-400 font-mono text-[11px] uppercase">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Resource</th>
                <th className="px-4 py-3">Metadata</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    Loading audit trail...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    No audit records match current filter.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr
                    key={l.id}
                    onClick={() => setSelectedLog(l)}
                    className="hover:bg-slate-800/35 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                      {new Date(l.createdAt).toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-200">
                      {l.actor?.email ?? 'anonymous'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">{l.actorRole}</td>
                    <td className="px-4 py-2.5 font-mono text-sky-300">{l.action}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">
                      {l.resourceType}
                      {l.resourceId ? `:${l.resourceId.slice(0, 14)}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 max-w-md truncate">
                      {l.metadata ? JSON.stringify(l.metadata) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400 font-mono">
          <span>{total} audit events</span>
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

      {selectedLog && (
        <div className="fixed inset-y-0 right-0 z-[1000] w-96 bg-[#0D1424] border-l border-slate-800 p-4 flex flex-col gap-3 text-xs shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <div className="font-mono font-semibold text-sky-300">{selectedLog.action}</div>
              <div className="font-mono text-[11px] text-slate-400">
                {new Date(selectedLog.createdAt).toLocaleString('en-IN')}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedLog(null)}
              className="p-1 rounded hover:bg-slate-800 text-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="space-y-1.5 font-mono text-[11px]">
            <div>
              <span className="text-slate-400">Actor: </span>
              <span className="text-slate-200">{selectedLog.actor?.email ?? 'anonymous'}</span>
            </div>
            <div>
              <span className="text-slate-400">Role: </span>
              <span className="text-slate-200">{selectedLog.actorRole}</span>
            </div>
            <div>
              <span className="text-slate-400">Resource: </span>
              <span className="text-slate-200">
                {selectedLog.resourceType} ({selectedLog.resourceId ?? '—'})
              </span>
            </div>
            <div>
              <span className="text-slate-400">IP: </span>
              <span className="text-slate-300">{selectedLog.ipAddress ?? '—'}</span>
            </div>
            <div>
              <span className="text-slate-400">Request ID: </span>
              <span className="text-slate-300">{selectedLog.requestId ?? '—'}</span>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(selectedLog.metadata ?? {}, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
