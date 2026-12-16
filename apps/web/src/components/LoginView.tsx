import React, { useState } from 'react';
import { Activity, AlertTriangle, Lock, Radio, ShieldCheck } from 'lucide-react';
import { SIMULATION_DISCLAIMER } from '@transitpulse/shared';
import { useTransit } from '../context/TransitContext';
import { ApiClientError } from '../api/client';

const DEMO_ACCOUNTS = [
  {
    label: 'Admin',
    email: 'admin@transitpulse.local',
    pass: 'Admin@Transit2026!',
    desc: 'Full Ops + Devices + Audit',
  },
  {
    label: 'Operator',
    email: 'operator@transitpulse.local',
    pass: 'Operator@Transit2026!',
    desc: 'Dispatch + Alerts + Fleet',
  },
  {
    label: 'Viewer',
    email: 'viewer@transitpulse.local',
    pass: 'Viewer@Transit2026!',
    desc: 'Read-Only Telemetry',
  },
];

export const LoginView: React.FC = () => {
  const { login } = useTransit();
  const [email, setEmail] = useState('admin@transitpulse.local');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await login(email, password);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Check API connectivity.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#080D17] flex flex-col justify-between p-6">
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-400">
            <Radio className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-wide text-slate-100 uppercase">
              TransitPulse
            </h1>
            <p className="text-xs text-slate-400">Real-Time Transit Intelligence Platform</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-mono text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5" />
          {SIMULATION_DISCLAIMER}
        </span>
      </div>

      <div className="mx-auto w-full max-w-md my-auto">
        <div className="rounded-xl border border-slate-800 bg-[#0E1525] p-7">
          <div className="mb-6">
            <div className="inline-flex items-center gap-2 text-xs font-mono text-sky-400 uppercase tracking-wider mb-2">
              <ShieldCheck className="w-4 h-4" /> Control Room Access
            </div>
            <h2 className="text-xl font-semibold text-slate-100">Operator Sign-In</h2>
            <p className="text-xs text-slate-400 mt-1">
              Authenticate to access simulated Ahmedabad fleet telemetry, H3 heatmaps, and alert
              triage.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Email
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                placeholder="operator@transitpulse.local"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none pr-9"
                  placeholder="••••••••••••"
                />
                <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-2.5" />
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-sky-700 hover:bg-sky-600 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition-colors flex items-center justify-center gap-2"
            >
              <Activity className="w-4 h-4" />
              {loading ? 'Authenticating...' : 'Enter Operations Console'}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-800">
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-2.5">
              Demo Assessment Roles (Quick Fill)
            </p>
            <div className="grid grid-cols-3 gap-2">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.label}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword(acc.pass);
                    setError(null);
                  }}
                  className="rounded-lg border border-slate-800 bg-slate-900/70 hover:border-sky-500/50 hover:bg-slate-800/80 p-2 text-left transition-colors"
                >
                  <div className="text-xs font-semibold text-slate-200">{acc.label}</div>
                  <div className="text-[10px] text-slate-400 leading-tight mt-0.5">{acc.desc}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="text-center text-[11px] text-slate-400 font-mono">
        TransitPulse · Modular Monolith + PostGIS 3.5 + Redis 7.4 + H3 Spatial Engine
      </div>
    </div>
  );
};
