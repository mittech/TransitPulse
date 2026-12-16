import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { AHMEDABAD_CENTER, type HeatmapCell, type LiveBusState } from '@transitpulse/shared';
import type { AlertItem, RouteItem } from '../types/models';

interface LiveMapCanvasProps {
  buses: LiveBusState[];
  routes: RouteItem[];
  heatmapCells: HeatmapCell[];
  alerts: AlertItem[];
  selectedBusId: string | null;
  onSelectBus?: (busId: string) => void;
  showBuses?: boolean;
  showRoutes?: boolean;
  showStops?: boolean;
  showHeatmap?: boolean;
  showDeviationBuffer?: boolean;
  showStartEnd?: boolean;
  darkTiles?: boolean;
  routeFilterId?: string | null;
  interactive?: boolean;
  centerOnBusId?: string | null;
  autoFollowSelected?: boolean;
  fitFleetTrigger?: number;
}

type MarkerVisualState = 'OFFLINE' | 'DEVIATION' | 'OVERSPEED' | 'ONLINE';

function getMarkerState(bus: LiveBusState, busAlerts: AlertItem[]): MarkerVisualState {
  if (bus.status === 'OFFLINE') return 'OFFLINE';
  if (busAlerts.some((a) => a.type === 'ROUTE_DEVIATION')) return 'DEVIATION';
  if (busAlerts.some((a) => a.type === 'OVERSPEED') || bus.speedKmh > 60) return 'OVERSPEED';
  return 'ONLINE';
}

function buildBusIcon(bus: LiveBusState, state: MarkerVisualState, isSelected: boolean): L.DivIcon {
  const palette: Record<MarkerVisualState, { color: string; badge: string }> = {
    ONLINE: { color: '#10B981', badge: '' },
    OVERSPEED: { color: '#F59E0B', badge: 'SPD' },
    DEVIATION: { color: '#F43F5E', badge: 'DEV' },
    OFFLINE: { color: '#94A3B8', badge: 'OFF' },
  };
  const { color, badge } = palette[state];
  const ring = isSelected ? 'box-shadow: 0 0 0 3px rgba(56,189,248,0.95);' : '';
  const badgeHtml = badge
    ? `<span style="margin-left:3px;padding:0 3px;border-radius:2px;background:${color};color:#080D17;font-weight:700;font-size:8px;">${badge}</span>`
    : '';

  const html = `
    <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
      <div style="width:28px;height:28px;border-radius:9999px;background:#090E1A;border:2px solid ${color};display:flex;align-items:center;justify-content:center;${ring}">
        <svg width="14" height="14" viewBox="0 0 24 24" style="transform:rotate(${bus.heading}deg);transition:transform 0.4s linear;">
          <path d="M12 2L19 20L12 16L5 20L12 2Z" fill="${color}" />
        </svg>
      </div>
      <span style="margin-top:2px;padding:1px 4px;border-radius:3px;background:rgba(8,13,23,0.92);border:1px solid ${color};color:#f1f5f9;font-family:JetBrains Mono,monospace;font-size:9px;white-space:nowrap;display:inline-flex;align-items:center;">
        ${bus.fleetNumber.replace('BUS-', '')}${badgeHtml}
      </span>
    </div>
  `;

  return L.divIcon({
    html,
    className: '',
    iconSize: [30, 38],
    iconAnchor: [0, 0],
  });
}

function hexStyle(busCount: number): L.PathOptions {
  if (busCount >= 3) {
    return {
      pane: 'heatmapPane',
      color: '#FB7185',
      weight: 2.2,
      opacity: 0.95,
      fillColor: '#F43F5E',
      fillOpacity: 0.56,
    };
  }
  if (busCount === 2) {
    return {
      pane: 'heatmapPane',
      color: '#FBBF24',
      weight: 2,
      opacity: 0.9,
      fillColor: '#F59E0B',
      fillOpacity: 0.44,
    };
  }
  return {
    pane: 'heatmapPane',
    color: '#38BDF8',
    weight: 1.8,
    opacity: 0.85,
    fillColor: '#0EA5E9',
    fillOpacity: 0.34,
  };
}

export const LiveMapCanvas: React.FC<LiveMapCanvasProps> = ({
  buses,
  routes,
  heatmapCells,
  alerts,
  selectedBusId,
  onSelectBus,
  showBuses = true,
  showRoutes = true,
  showStops = false,
  showHeatmap = true,
  showDeviationBuffer = false,
  showStartEnd = false,
  darkTiles = true,
  routeFilterId = null,
  interactive = true,
  centerOnBusId = null,
  autoFollowSelected = false,
  fitFleetTrigger = 0,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const bufferLayerRef = useRef<L.LayerGroup | null>(null);
  const routesLayerRef = useRef<L.LayerGroup | null>(null);
  const stopsLayerRef = useRef<L.LayerGroup | null>(null);
  const heatmapLayerRef = useRef<L.LayerGroup | null>(null);
  const heatEntriesRef = useRef<
    Map<string, { polygon: L.Polygon; badge: L.Marker; count: number }>
  >(new Map());
  const busesRef = useRef<LiveBusState[]>(buses);
  busesRef.current = buses;
  const busLayerRef = useRef<L.LayerGroup | null>(null);
  const busMarkersRef = useRef<Map<string, L.Marker>>(new Map());

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: AHMEDABAD_CENTER,
      zoom: 12,
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive,
      attributionControl: true,
    });

    // Dedicated panes for predictable visual stacking (tiles 200 -> heatmap 350 -> routes/stops 400 -> markers 600)
    const heatPane = map.createPane('heatmapPane');
    heatPane.style.zIndex = '350';

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors | Simulated Data',
      maxZoom: 19,
    }).addTo(map);

    heatmapLayerRef.current = L.layerGroup().addTo(map);
    bufferLayerRef.current = L.layerGroup().addTo(map);
    routesLayerRef.current = L.layerGroup().addTo(map);
    stopsLayerRef.current = L.layerGroup().addTo(map);
    busLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      busMarkersRef.current.clear();
      heatEntriesRef.current.clear();
    };
  }, [interactive]);

  // Render Routes, Optional Deviation Buffer & Numbered Stops
  useEffect(() => {
    const bufferLayer = bufferLayerRef.current;
    const routesLayer = routesLayerRef.current;
    const stopsLayer = stopsLayerRef.current;
    if (!bufferLayer || !routesLayer || !stopsLayer) return;

    bufferLayer.clearLayers();
    routesLayer.clearLayers();
    stopsLayer.clearLayers();

    const visibleRoutes = routeFilterId ? routes.filter((r) => r.id === routeFilterId) : routes;

    if (showRoutes) {
      for (const r of visibleRoutes) {
        const latLngs: [number, number][] = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        if (showDeviationBuffer) {
          L.polyline(latLngs, {
            color: r.colorHex,
            weight: 22,
            opacity: 0.16,
            lineCap: 'round',
          })
            .bindTooltip(`${r.code} ±${r.deviationThresholdMeters}m corridor buffer`)
            .addTo(bufferLayer);
        }

        L.polyline(latLngs, {
          color: r.colorHex,
          weight: 3.5,
          opacity: 0.78,
        })
          .bindTooltip(`${r.code} · ${r.name}`, { sticky: true })
          .addTo(routesLayer);

        if (showStartEnd && latLngs.length >= 2) {
          const start = latLngs[0];
          const end = latLngs[latLngs.length - 1];
          L.marker(start, {
            icon: L.divIcon({
              className: '',
              html: `<div style="transform:translate(-50%,-50%);padding:2px 6px;border-radius:4px;background:#10B981;color:#052E16;font-family:JetBrains Mono,monospace;font-size:10px;font-weight:700;border:1px solid #ECFDF5;">START</div>`,
            }),
          })
            .bindTooltip(`${r.code} Origin`)
            .addTo(stopsLayer);

          L.marker(end, {
            icon: L.divIcon({
              className: '',
              html: `<div style="transform:translate(-50%,-50%);padding:2px 6px;border-radius:4px;background:#BE123C;color:#FFF1F2;font-family:JetBrains Mono,monospace;font-size:10px;font-weight:700;border:1px solid #FFE4E6;">END</div>`,
            }),
          })
            .bindTooltip(`${r.code} Terminal`)
            .addTo(stopsLayer);
        }
      }
    }

    if (showStops) {
      for (const r of visibleRoutes) {
        for (const s of r.stops) {
          L.marker([s.latitude, s.longitude], {
            icon: L.divIcon({
              className: '',
              html: `<div style="transform:translate(-50%,-50%);width:18px;height:18px;border-radius:9999px;background:#0F172A;border:2px solid ${r.colorHex};color:#F8FAFC;font-family:JetBrains Mono,monospace;font-size:9px;font-weight:700;display:flex;align-items:center;justify-content:center;">${s.sequenceOrder}</div>`,
            }),
          })
            .bindTooltip(`${r.code} Stop #${s.sequenceOrder}: ${s.name}`)
            .addTo(stopsLayer);
        }
      }
    }
  }, [routes, showRoutes, showStops, showDeviationBuffer, showStartEnd, routeFilterId]);

  // Render & update H3 Heatmap Hexagons in-place so 5s ticks never tear down clickable layers
  useEffect(() => {
    const heatLayer = heatmapLayerRef.current;
    if (!heatLayer) return;

    if (!showHeatmap) {
      heatLayer.clearLayers();
      heatEntriesRef.current.clear();
      return;
    }

    const buildPopupHtml = (cell: HeatmapCell) => {
      const hexBuses = busesRef.current.filter(
        (b) => b.status === 'ONLINE' && b.h3Index === cell.h3Index,
      );
      const busListHtml =
        hexBuses.length > 0
          ? hexBuses
              .map(
                (b) =>
                  `<div style="margin-top:2px;">• <strong>${b.fleetNumber}</strong> (${b.routeCode ?? '—'}) · ${b.speedKmh.toFixed(0)} km/h</div>`,
              )
              .join('')
          : '<div style="color:#94a3b8;">Active in cell</div>';

      return `
        <div style="font-family:JetBrains Mono,monospace;font-size:11px;min-width:190px;">
          <div style="color:#38BDF8;font-weight:700;">H3 Cell ${cell.h3Index}</div>
          <div style="margin-top:2px;color:#e2e8f0;">Density: <strong>${cell.busCount}</strong> active bus${cell.busCount === 1 ? '' : 'es'}</div>
          <div style="color:#94a3b8;font-size:10px;">Center: ${cell.center[0].toFixed(4)}, ${cell.center[1].toFixed(4)}</div>
          <div style="margin-top:6px;border-top:1px solid #1e293b;padding-top:4px;">${busListHtml}</div>
        </div>
      `;
    };

    const buildBadgeIcon = (count: number) =>
      L.divIcon({
        className: '',
        html: `<div style="transform:translate(-50%,-50%);width:18px;height:18px;border-radius:9999px;background:rgba(8,13,23,0.9);border:1px solid rgba(255,255,255,0.5);color:#f8fafc;font-family:JetBrains Mono,monospace;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;">${count}</div>`,
      });

    const nextIds = new Set(heatmapCells.map((c) => c.h3Index));
    for (const [hexId, entry] of heatEntriesRef.current.entries()) {
      if (!nextIds.has(hexId)) {
        heatLayer.removeLayer(entry.polygon);
        heatLayer.removeLayer(entry.badge);
        heatEntriesRef.current.delete(hexId);
      }
    }

    for (const cell of heatmapCells) {
      const existing = heatEntriesRef.current.get(cell.h3Index);
      const tooltipHtml = `<span style="font-family:JetBrains Mono,monospace;font-size:11px;">H3 ${cell.h3Index.slice(0, 9)} · <strong>${cell.busCount}</strong> bus${cell.busCount === 1 ? '' : 'es'}</span>`;

      if (existing) {
        if (existing.count !== cell.busCount) {
          existing.polygon.setStyle(hexStyle(cell.busCount));
          existing.polygon.setTooltipContent(tooltipHtml);
          existing.badge.setIcon(buildBadgeIcon(cell.busCount));
          existing.count = cell.busCount;
        }
        continue;
      }

      const polygon = L.polygon(cell.boundary, hexStyle(cell.busCount))
        .bindTooltip(tooltipHtml, { sticky: true })
        .bindPopup(() => buildPopupHtml(cell))
        .addTo(heatLayer);

      const badge = L.marker(cell.center, {
        pane: 'heatmapPane',
        interactive: true,
        icon: buildBadgeIcon(cell.busCount),
      })
        .on('click', () => polygon.openPopup())
        .addTo(heatLayer);

      heatEntriesRef.current.set(cell.h3Index, { polygon, badge, count: cell.busCount });
    }
  }, [heatmapCells, showHeatmap]);

  // Update Bus Markers in-place
  useEffect(() => {
    const busLayer = busLayerRef.current;
    if (!busLayer) return;

    const activeAlertsByBus = new Map<string, AlertItem[]>();
    for (const a of alerts) {
      if (a.status === 'RESOLVED') continue;
      const list = activeAlertsByBus.get(a.busId) ?? [];
      list.push(a);
      activeAlertsByBus.set(a.busId, list);
    }

    const visibleBuses = showBuses
      ? buses.filter((b) => !routeFilterId || b.routeId === routeFilterId)
      : [];
    const visibleIds = new Set(visibleBuses.map((b) => b.busId));

    for (const [id, marker] of busMarkersRef.current.entries()) {
      if (!visibleIds.has(id)) {
        busLayer.removeLayer(marker);
        busMarkersRef.current.delete(id);
      }
    }

    for (const bus of visibleBuses) {
      if (!Number.isFinite(bus.latitude) || !Number.isFinite(bus.longitude)) continue;
      const state = getMarkerState(bus, activeAlertsByBus.get(bus.busId) ?? []);
      const icon = buildBusIcon(bus, state, bus.busId === selectedBusId);
      const existing = busMarkersRef.current.get(bus.busId);

      if (existing) {
        existing.setLatLng([bus.latitude, bus.longitude]);
        existing.setIcon(icon);
      } else {
        const marker = L.marker([bus.latitude, bus.longitude], { icon }).addTo(busLayer);
        marker.on('click', () => {
          onSelectBus?.(bus.busId);
        });
        busMarkersRef.current.set(bus.busId, marker);
      }
    }
  }, [buses, alerts, showBuses, routeFilterId, selectedBusId, onSelectBus]);

  // Pan to requested bus or auto-follow selected bus
  useEffect(() => {
    const followId = autoFollowSelected ? selectedBusId : centerOnBusId;
    if (!followId || !mapRef.current) return;
    const target = buses.find((b) => b.busId === followId);
    if (target && Number.isFinite(target.latitude) && Number.isFinite(target.longitude)) {
      mapRef.current.panTo([target.latitude, target.longitude], { animate: true });
    }
  }, [centerOnBusId, selectedBusId, autoFollowSelected, buses]);

  // Fit map bounds to all visible buses when requested
  useEffect(() => {
    if (fitFleetTrigger === 0 || !mapRef.current) return;
    const pts = buses
      .filter(
        (b) =>
          (!routeFilterId || b.routeId === routeFilterId) &&
          Number.isFinite(b.latitude) &&
          Number.isFinite(b.longitude),
      )
      .map((b) => [b.latitude, b.longitude] as [number, number]);
    if (pts.length > 0) {
      mapRef.current.fitBounds(L.latLngBounds(pts).pad(0.15), { animate: true });
    }
  }, [fitFleetTrigger, buses, routeFilterId]);

  return (
    <div className={`w-full h-full ${darkTiles ? 'tp-map-dark' : ''}`}>
      <div
        ref={containerRef}
        className="w-full h-full"
        aria-label="Ahmedabad simulated transit live map"
      />
    </div>
  );
};
