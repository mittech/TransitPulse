import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { AHMEDABAD_CENTER, type HeatmapCell, type LiveBusState } from '@transitpulse/shared';
import type { AlertItem, RouteItem } from '../types/models';
import {
  buildBusMarkerNode,
  buildHexCountBadgeNode,
  buildHexPopupNode,
  buildHexTooltipNode,
  buildStopNumberNode,
  buildTerminalBadgeNode,
  buildTextElement,
  sanitizeHexColor,
} from '../utils/safeDom';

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

  return L.divIcon({
    html: buildBusMarkerNode(bus, color, badge, isSelected),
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
        const safeColor = sanitizeHexColor(r.colorHex);
        const latLngs: [number, number][] = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
        if (showDeviationBuffer) {
          L.polyline(latLngs, {
            color: safeColor,
            weight: 22,
            opacity: 0.16,
            lineCap: 'round',
          })
            .bindTooltip(
              buildTextElement(`${r.code} ±${r.deviationThresholdMeters}m corridor buffer`),
            )
            .addTo(bufferLayer);
        }

        L.polyline(latLngs, {
          color: safeColor,
          weight: 3.5,
          opacity: 0.78,
        })
          .bindTooltip(buildTextElement(`${r.code} · ${r.name}`), { sticky: true })
          .addTo(routesLayer);

        if (showStartEnd && latLngs.length >= 2) {
          const start = latLngs[0];
          const end = latLngs[latLngs.length - 1];
          L.marker(start, {
            icon: L.divIcon({
              className: '',
              html: buildTerminalBadgeNode('START', '#10B981', '#052E16', '#ECFDF5'),
            }),
          })
            .bindTooltip(buildTextElement(`${r.code} Origin`))
            .addTo(stopsLayer);

          L.marker(end, {
            icon: L.divIcon({
              className: '',
              html: buildTerminalBadgeNode('END', '#BE123C', '#FFF1F2', '#FFE4E6'),
            }),
          })
            .bindTooltip(buildTextElement(`${r.code} Terminal`))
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
              html: buildStopNumberNode(s.sequenceOrder, r.colorHex),
            }),
          })
            .bindTooltip(buildTextElement(`${r.code} Stop #${s.sequenceOrder}: ${s.name}`))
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

    const buildPopupEl = (cell: HeatmapCell) => {
      const hexBuses = busesRef.current.filter(
        (b) => b.status === 'ONLINE' && b.h3Index === cell.h3Index,
      );
      return buildHexPopupNode(cell, hexBuses);
    };

    const buildBadgeIcon = (count: number) =>
      L.divIcon({
        className: '',
        html: buildHexCountBadgeNode(count),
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
      const tooltipEl = buildHexTooltipNode(cell.h3Index, cell.busCount);

      if (existing) {
        if (existing.count !== cell.busCount) {
          existing.polygon.setStyle(hexStyle(cell.busCount));
          existing.polygon.setTooltipContent(tooltipEl);
          existing.badge.setIcon(buildBadgeIcon(cell.busCount));
          existing.count = cell.busCount;
        }
        continue;
      }

      const polygon = L.polygon(cell.boundary, hexStyle(cell.busCount))
        .bindTooltip(tooltipEl, { sticky: true })
        .bindPopup(() => buildPopupEl(cell))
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
        role="region"
        className="w-full h-full"
        aria-label="Ahmedabad simulated transit live map"
      />
    </div>
  );
};
