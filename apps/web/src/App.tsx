import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  History,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Menu,
  Radio,
  RefreshCw,
  Route,
  Shield,
  WifiOff,
  X,
} from 'lucide-react';
import { SIMULATION_DISCLAIMER } from '@transitpulse/shared';
import { TransitProvider, useTransit } from './context/TransitContext';
import { LoginView } from './components/LoginView';

const OverviewPage = lazy(() =>
  import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage })),
);
const LiveTrackingPage = lazy(() =>
  import('./pages/LiveTrackingPage').then((m) => ({ default: m.LiveTrackingPage })),
);
const FleetPage = lazy(() => import('./pages/FleetPage').then((m) => ({ default: m.FleetPage })));
const DevicesPage = lazy(() =>
  import('./pages/DevicesPage').then((m) => ({ default: m.DevicesPage })),
);
const RoutesPage = lazy(() =>
  import('./pages/RoutesPage').then((m) => ({ default: m.RoutesPage })),
);
const TripsPage = lazy(() => import('./pages/TripsPage').then((m) => ({ default: m.TripsPage })));
const AlertsPage = lazy(() =>
  import('./pages/AlertsPage').then((m) => ({ default: m.AlertsPage })),
);
const AuditLogsPage = lazy(() =>
  import('./pages/AuditLogsPage').then((m) => ({ default: m.AuditLogsPage })),
);

type NavKey = 'overview' | 'live' | 'fleet' | 'devices' | 'routes' | 'trips' | 'alerts' | 'audit';

const VALID_NAVS = new Set<NavKey>([
  'overview',
  'live',
  'fleet',
  'devices',
  'routes',
  'trips',
  'alerts',
  'audit',
]);

function readNavFromLocation(): NavKey {
  if (typeof window === 'undefined') return 'live';
  const slug = window.location.pathname.replace(/^\/+|\/+$/g, '') as NavKey;
  return VALID_NAVS.has(slug) ? slug : 'live';
}

const ControlRoomShell: React.FC = () => {
  const {
    user,
    authReady,
    wsStatus,
    lastSyncedAt,
    syncError,
    loadingSnapshots,
    buses,
    alerts,
    logout,
    refreshAllSnapshots,
    setSelectedBusId,
  } = useTransit();
  const [activeNav, setActiveNav] = useState<NavKey>(readNavFromLocation);
  const [tripBusId, setTripBusId] = useState<string | null>(null);
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navigateTo = useCallback((key: NavKey, replace = false) => {
    setActiveNav(key);
    setMobileMenuOpen(false);
    if (typeof window !== 'undefined') {
      const targetPath = `/${key}`;
      if (window.location.pathname !== targetPath) {
        if (replace) {
          window.history.replaceState({ nav: key }, '', targetPath);
        } else {
          window.history.pushState({ nav: key }, '', targetPath);
        }
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveNav(readNavFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setTripBusId(null);
      setMobileMenuOpen(false);
      setActiveNav('live');
      if (typeof window !== 'undefined' && window.location.pathname !== '/') {
        window.history.replaceState(null, '', '/');
      }
    } else if (activeNav === 'audit' && user.role !== 'ADMIN') {
      navigateTo('live', true);
    } else if (typeof window !== 'undefined' && window.location.pathname === '/') {
      navigateTo(activeNav, true);
    }
  }, [authReady, user, activeNav, navigateTo]);

  if (!authReady) {
    return (
      <div className="h-screen bg-[#080D17] flex items-center justify-center text-xs font-mono text-slate-400">
        Initializing TransitPulse Control Room...
      </div>
    );
  }

  if (!user) {
    return <LoginView />;
  }

  const onlineCount = buses.filter((b) => b.status === 'ONLINE').length;
  const openAlertsCount = alerts.filter((a) => a.status !== 'RESOLVED').length;

  const navItems: Array<{
    key: NavKey;
    label: string;
    icon: React.ReactNode;
    adminOnly?: boolean;
    badge?: number;
  }> = [
    { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4 shrink-0" /> },
    { key: 'live', label: 'Live Tracking', icon: <MapIcon className="w-4 h-4 shrink-0" /> },
    { key: 'fleet', label: 'Fleet', icon: <Bus className="w-4 h-4 shrink-0" /> },
    { key: 'devices', label: 'GPS Devices', icon: <Cpu className="w-4 h-4 shrink-0" /> },
    { key: 'routes', label: 'Routes & Stops', icon: <Route className="w-4 h-4 shrink-0" /> },
    { key: 'trips', label: 'Trip History', icon: <History className="w-4 h-4 shrink-0" /> },
    {
      key: 'alerts',
      label: 'Alerts',
      icon: <AlertTriangle className="w-4 h-4 shrink-0" />,
      badge: openAlertsCount > 0 ? openAlertsCount : undefined,
    },
    {
      key: 'audit',
      label: 'Audit Logs',
      icon: <Shield className="w-4 h-4 shrink-0" />,
      adminOnly: true,
    },
  ];

  const visibleNav = navItems.filter((n) => !n.adminOnly || user.role === 'ADMIN');

  return (
    <div className="h-screen flex flex-col bg-[#080D17] text-slate-100 overflow-hidden">
      {/* Persistent Top Command Bar */}
      <header className="h-12 shrink-0 border-b border-slate-800 bg-[#0B1220] px-3 sm:px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="md:hidden p-1.5 rounded border border-slate-800 hover:bg-slate-800 text-slate-300"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
          <div className="flex items-center gap-2 shrink-0">
            <Radio className="w-4 h-4 text-sky-400" />
            <span className="font-semibold text-sm tracking-wide">TransitPulse</span>
          </div>
          <span className="hidden lg:inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono text-amber-300 truncate">
            {SIMULATION_DISCLAIMER}
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 text-xs font-mono shrink-0">
          <span
            className="hidden xl:inline-flex items-center gap-1 text-[11px] text-slate-400 tabular-nums"
            title="Last authoritative telemetry synchronization"
          >
            <Clock className="w-3 h-3 text-slate-500" />
            {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString('en-IN') : '—'}
          </span>

          <button
            type="button"
            onClick={() => void refreshAllSnapshots()}
            className="p-1.5 rounded border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-slate-200"
            title="Force resync snapshots"
            aria-label="Force resync snapshots"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingSnapshots ? 'animate-spin text-sky-400' : ''}`}
            />
          </button>

          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] ${
              wsStatus === 'connected'
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : wsStatus === 'connecting'
                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                  : 'bg-red-500/10 text-red-300 border-red-500/30'
            }`}
          >
            <Activity className="w-3 h-3" />
            <span className="hidden sm:inline">WS:</span> {wsStatus.toUpperCase()}
          </span>

          <span className="hidden sm:inline text-slate-300 tabular-nums text-[11px]">
            <span className="text-emerald-400 font-semibold">{onlineCount}</span>/{buses.length}{' '}
            ONLINE
          </span>

          <button
            type="button"
            onClick={() => navigateTo('alerts')}
            className={`px-2 py-0.5 rounded border tabular-nums text-[11px] ${
              openAlertsCount > 0
                ? 'bg-red-500/15 text-red-300 border-red-500/30 hover:bg-red-500/25'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}
          >
            {openAlertsCount} ALERTS
          </button>

          <a
            href="/api/docs"
            target="_blank"
            rel="noreferrer"
            className="hidden md:inline-flex items-center gap-1 text-slate-400 hover:text-sky-400 text-[11px]"
            title="OpenAPI / Swagger UI"
          >
            <FileText className="w-3.5 h-3.5" /> API Docs
          </a>

          <div className="flex items-center gap-2 pl-2 border-l border-slate-800">
            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 text-[10px]">
              {user.role}
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100"
              title={`Sign out (${user.email})`}
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Disconnected / Sync Error Banner */}
      {(wsStatus === 'disconnected' || syncError) && (
        <div
          role="status"
          className="bg-amber-500/10 border-b border-amber-500/30 px-4 py-1.5 text-xs text-amber-200 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2">
            <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            {syncError || 'Real-time WebSocket disconnected. Attempting automatic reconnect...'}
          </span>
          <button
            type="button"
            onClick={() => void refreshAllSnapshots()}
            className="underline font-medium hover:text-white"
          >
            Retry Now
          </button>
        </div>
      )}

      {/* Body: Responsive Drawer (mobile) + Expandable Sidebar (tablet/desktop) + Active Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {mobileMenuOpen && (
          <div
            className="fixed inset-x-0 bottom-0 top-12 z-[1050] bg-black/60 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}
        <aside
          aria-label="Primary Navigation"
          className={`${
            mobileMenuOpen
              ? 'fixed inset-y-12 left-0 z-[1100] flex w-56 shadow-2xl'
              : 'hidden md:flex'
          } ${
            sidebarExpanded ? 'md:w-48' : 'md:w-16'
          } shrink-0 border-r border-slate-800 bg-[#0B1220] flex-col justify-between py-3 transition-all duration-150`}
        >
          <nav className="px-2 space-y-1 overflow-y-auto">
            {visibleNav.map((item) => {
              const active = activeNav === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (item.key !== 'trips') setTripBusId(null);
                    navigateTo(item.key);
                  }}
                  title={!sidebarExpanded && !mobileMenuOpen ? item.label : undefined}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    active
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-500/40'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {item.icon}
                    {(sidebarExpanded || mobileMenuOpen) && (
                      <span className="truncate">{item.label}</span>
                    )}
                  </span>
                  {(sidebarExpanded || mobileMenuOpen) && item.badge !== undefined && (
                    <span className="font-mono text-[10px] px-1.5 py-0.2 rounded bg-red-500/20 text-red-300 border border-red-500/30">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="hidden md:block px-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={() => setSidebarExpanded((v) => !v)}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center justify-center gap-2 text-[11px] font-mono text-slate-400 hover:text-slate-200 hover:bg-slate-800/50"
              aria-label={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
            >
              {sidebarExpanded ? (
                <>
                  <ChevronLeft className="w-3.5 h-3.5" /> Collapse
                </>
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </aside>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
          <Suspense
            fallback={
              <div className="h-full flex items-center justify-center bg-[#090D16] text-slate-400 text-xs font-mono">
                Loading control module...
              </div>
            }
          >
            {activeNav === 'overview' && (
              <OverviewPage
                onNavigateLive={() => navigateTo('live')}
                onSelectBusAndGoLive={(busId) => {
                  setSelectedBusId(busId);
                  navigateTo('live');
                }}
              />
            )}
            {activeNav === 'live' && (
              <LiveTrackingPage
                onOpenTripHistory={(busId) => {
                  setTripBusId(busId);
                  navigateTo('trips');
                }}
              />
            )}
            {activeNav === 'fleet' && <FleetPage />}
            {activeNav === 'devices' && <DevicesPage />}
            {activeNav === 'routes' && <RoutesPage />}
            {activeNav === 'trips' && <TripsPage initialBusId={tripBusId} />}
            {activeNav === 'alerts' && <AlertsPage />}
            {activeNav === 'audit' && user.role === 'ADMIN' && <AuditLogsPage />}
          </Suspense>
        </main>
      </div>
    </div>
  );
};

export function App() {
  return (
    <TransitProvider>
      <ControlRoomShell />
    </TransitProvider>
  );
}

export default App;
