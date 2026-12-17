import type { HeatmapCell, LiveBusState } from '@transitpulse/shared';

const HEX_COLOR_RE = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;
const SVG_NS = 'http://www.w3.org/2000/svg';

export function sanitizeHexColor(value: string | null | undefined, fallback = '#0EA5E9'): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : fallback;
}

export function safeHeading(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

export function buildTextElement(
  text: string,
  tag: keyof HTMLElementTagNameMap = 'span',
): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function buildBusMarkerNode(
  bus: LiveBusState,
  color: string,
  badge: string,
  isSelected: boolean,
): HTMLElement {
  const safeColor = sanitizeHexColor(color, '#10B981');
  const heading = safeHeading(bus.heading);

  const root = document.createElement('div');
  Object.assign(root.style, {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    transform: 'translate(-50%,-50%)',
  });

  const circle = document.createElement('div');
  Object.assign(circle.style, {
    width: '28px',
    height: '28px',
    borderRadius: '9999px',
    background: '#090E1A',
    border: `2px solid ${safeColor}`,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  });
  if (isSelected) {
    circle.style.boxShadow = '0 0 0 3px rgba(56,189,248,0.95)';
  }

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.style.transform = `rotate(${heading}deg)`;
  svg.style.transition = 'transform 0.4s linear';

  const arrow = document.createElementNS(SVG_NS, 'path');
  arrow.setAttribute('d', 'M12 2L19 20L12 16L5 20L12 2Z');
  arrow.setAttribute('fill', safeColor);
  svg.appendChild(arrow);
  circle.appendChild(svg);

  const label = document.createElement('span');
  Object.assign(label.style, {
    marginTop: '2px',
    padding: '1px 4px',
    borderRadius: '3px',
    background: 'rgba(8,13,23,0.92)',
    border: `1px solid ${safeColor}`,
    color: '#f1f5f9',
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '9px',
    whiteSpace: 'nowrap',
    display: 'inline-flex',
    alignItems: 'center',
  });
  label.textContent = bus.fleetNumber.replace('BUS-', '');

  if (badge) {
    const badgeEl = document.createElement('span');
    Object.assign(badgeEl.style, {
      marginLeft: '3px',
      padding: '0 3px',
      borderRadius: '2px',
      background: safeColor,
      color: '#080D17',
      fontWeight: '700',
      fontSize: '8px',
    });
    badgeEl.textContent = badge;
    label.appendChild(badgeEl);
  }

  root.appendChild(circle);
  root.appendChild(label);
  return root;
}

export function buildTerminalBadgeNode(
  text: string,
  bgColor: string,
  textColor: string,
  borderColor: string,
): HTMLElement {
  const el = document.createElement('div');
  Object.assign(el.style, {
    transform: 'translate(-50%,-50%)',
    padding: '2px 6px',
    borderRadius: '4px',
    background: bgColor,
    color: textColor,
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '10px',
    fontWeight: '700',
    border: `1px solid ${borderColor}`,
  });
  el.textContent = text;
  return el;
}

export function buildStopNumberNode(sequenceOrder: number, colorHex: string): HTMLElement {
  const safeColor = sanitizeHexColor(colorHex, '#0EA5E9');
  const el = document.createElement('div');
  Object.assign(el.style, {
    transform: 'translate(-50%,-50%)',
    width: '18px',
    height: '18px',
    borderRadius: '9999px',
    background: '#0F172A',
    border: `2px solid ${safeColor}`,
    color: '#F8FAFC',
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '9px',
    fontWeight: '700',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  });
  el.textContent = String(Number.isFinite(sequenceOrder) ? sequenceOrder : '');
  return el;
}

export function buildHexCountBadgeNode(count: number): HTMLElement {
  const el = document.createElement('div');
  Object.assign(el.style, {
    transform: 'translate(-50%,-50%)',
    width: '18px',
    height: '18px',
    borderRadius: '9999px',
    background: 'rgba(8,13,23,0.9)',
    border: '1px solid rgba(255,255,255,0.5)',
    color: '#f8fafc',
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '10px',
    fontWeight: '700',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  });
  el.textContent = String(count);
  return el;
}

export function buildHexTooltipNode(h3Index: string, busCount: number): HTMLElement {
  const span = document.createElement('span');
  Object.assign(span.style, {
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '11px',
  });
  span.appendChild(document.createTextNode(`H3 ${h3Index.slice(0, 9)} · `));
  const strong = document.createElement('strong');
  strong.textContent = String(busCount);
  span.appendChild(strong);
  span.appendChild(document.createTextNode(` bus${busCount === 1 ? '' : 'es'}`));
  return span;
}

export function buildHexPopupNode(cell: HeatmapCell, activeBuses: LiveBusState[]): HTMLElement {
  const root = document.createElement('div');
  Object.assign(root.style, {
    fontFamily: 'JetBrains Mono,monospace',
    fontSize: '11px',
    minWidth: '190px',
  });

  const title = document.createElement('div');
  Object.assign(title.style, { color: '#38BDF8', fontWeight: '700' });
  title.textContent = `H3 Cell ${cell.h3Index}`;

  const density = document.createElement('div');
  Object.assign(density.style, { marginTop: '2px', color: '#e2e8f0' });
  density.appendChild(document.createTextNode('Density: '));
  const densityCount = document.createElement('strong');
  densityCount.textContent = String(cell.busCount);
  density.appendChild(densityCount);
  density.appendChild(document.createTextNode(` active bus${cell.busCount === 1 ? '' : 'es'}`));

  const center = document.createElement('div');
  Object.assign(center.style, { color: '#94a3b8', fontSize: '10px' });
  center.textContent = `Center: ${cell.center[0].toFixed(4)}, ${cell.center[1].toFixed(4)}`;

  const list = document.createElement('div');
  Object.assign(list.style, {
    marginTop: '6px',
    borderTop: '1px solid #1e293b',
    paddingTop: '4px',
  });

  if (activeBuses.length > 0) {
    for (const b of activeBuses) {
      const row = document.createElement('div');
      row.style.marginTop = '2px';
      row.appendChild(document.createTextNode('• '));
      const fleet = document.createElement('strong');
      fleet.textContent = b.fleetNumber;
      row.appendChild(fleet);
      row.appendChild(
        document.createTextNode(` (${b.routeCode ?? '—'}) · ${b.speedKmh.toFixed(0)} km/h`),
      );
      list.appendChild(row);
    }
  } else {
    const empty = document.createElement('div');
    empty.style.color = '#94a3b8';
    empty.textContent = 'Active in cell';
    list.appendChild(empty);
  }

  root.appendChild(title);
  root.appendChild(density);
  root.appendChild(center);
  root.appendChild(list);
  return root;
}
