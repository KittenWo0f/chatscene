const SVG_NS = 'http://www.w3.org/2000/svg';

export type UiButtonVariant = 'default' | 'primary' | 'danger' | 'success' | 'ghost';

export function uiButton(
  label: string,
  onClick: () => void,
  variant: UiButtonVariant = 'default',
  small = false,
): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  const classes = ['cs-btn'];
  if (variant !== 'default') classes.push(`cs-btn-${variant}`);
  if (small) classes.push('cs-btn-sm');
  b.className = classes.join(' ');
  b.onclick = onClick;
  return b;
}

function createSvg(width: number, height: number, viewBox: string, fill = 'none'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', fill);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function menuIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  for (const y of [3.5, 8, 12.5]) {
    svg.appendChild(
      svgEl('line', { x1: 2, y1: y, x2: 14, y2: y, stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' }),
    );
  }
  return svg;
}

export function chatIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.appendChild(
    svgEl('path', {
      d: 'M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.3l-2.9 2.2v-2.2H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z',
      stroke: 'currentColor',
      'stroke-width': 1.45,
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

export function smileyIcon(): SVGSVGElement {
  const svg = createSvg(16, 16, '0 0 16 16');
  svg.append(
    svgEl('circle', { cx: 8, cy: 8, r: 6.2, stroke: 'currentColor', 'stroke-width': 1.4 }),
    svgEl('circle', { cx: 5.8, cy: 6.6, r: 0.9, fill: 'currentColor' }),
    svgEl('circle', { cx: 10.2, cy: 6.6, r: 0.9, fill: 'currentColor' }),
    svgEl('path', { d: 'M5.4 9.7c.6 1.1 1.6 1.6 2.6 1.6s2-.5 2.6-1.6', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }),
  );
  return svg;
}

export function slidersIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  for (const [y, cx] of [
    [4.2, 5.2],
    [8, 10.8],
    [11.8, 6.4],
  ] as const) {
    svg.append(
      svgEl('line', { x1: 2, y1: y, x2: 14, y2: y, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }),
      svgEl('circle', { cx, cy: y, r: 1.7, fill: 'var(--cs-surface)', stroke: 'currentColor', 'stroke-width': 1.35 }),
    );
  }
  return svg;
}

export function playSvgIcon(): SVGSVGElement {
  const svg = createSvg(18, 18, '0 0 18 18');
  svg.appendChild(svgEl('path', { d: 'M5 3.6l9.5 5.4L5 14.4V3.6z', fill: 'currentColor' }));
  return svg;
}

export function xSvgIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 24 24', 'currentColor');
  svg.appendChild(
    svgEl('path', {
      d: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
    }),
  );
  return svg;
}

export function telegramSvgIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 24 24', 'currentColor');
  svg.appendChild(
    svgEl('path', {
      d: 'M21.9 4.6c.3-1.2-.8-2.2-2-1.7L2.8 9.6c-1.2.5-1.1 2.2.1 2.6l4.4 1.4 1.7 5.4c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9L21.9 4.6zm-5.2 3.1-7.4 6.6-.3 3.2-1.1-3.6 8.8-6.2z',
    }),
  );
  return svg;
}

export function fullscreenIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function exitFullscreenIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M6 2.5V6H2.5M10 6V2.5M10 6h3.5M6 13.5V10H2.5M10 10v3.5M10 10h3.5', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function undoIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M5.5 4.2L2.4 7.2l3.1 3M2.8 7.2h6.7a4 4 0 0 1 0 8H7.2', stroke: 'currentColor', 'stroke-width': 1.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function redoIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M10.5 4.2l3.1 3-3.1 3M13.2 7.2H6.5a4 4 0 0 0 0 8h2.3', stroke: 'currentColor', 'stroke-width': 1.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function gridIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M2.5 5.8h11M2.5 10.2h11M5.8 2.5v11M10.2 2.5v11', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round' }),
  );
  return svg;
}

export function fitIcon(): SVGSVGElement {
  const svg = createSvg(15, 15, '0 0 16 16');
  svg.append(
    svgEl('rect', { x: 4.5, y: 4.5, width: 7, height: 7, rx: 1, stroke: 'currentColor', 'stroke-width': 1.35 }),
    svgEl('path', { d: 'M2 5V2.5h2.5M14 5V2.5h-2.5M2 11v2.5h2.5M14 11v2.5h-2.5', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round' }),
  );
  return svg;
}

export function eyeIcon(visible = true): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4Z', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linejoin': 'round' }),
    svgEl('circle', { cx: 8, cy: 8, r: 1.7, fill: 'currentColor' }),
  );
  if (!visible) {
    svg.appendChild(svgEl('line', { x1: 2.5, y1: 13.5, x2: 13.5, y2: 2.5, stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
  }
  return svg;
}

export function lockIcon(locked = true): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('rect', { x: 3.5, y: 7.2, width: 9, height: 6.3, rx: 1.4, stroke: 'currentColor', 'stroke-width': 1.35 }),
    svgEl('path', {
      d: locked ? 'M5.5 7.2V5a2.5 2.5 0 0 1 5 0v2.2' : 'M5.5 7.2V5a2.5 2.5 0 0 1 4.7-1.2',
      stroke: 'currentColor',
      'stroke-width': 1.35,
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

export function trashIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('path', { d: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function copyIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.2, stroke: 'currentColor', 'stroke-width': 1.35 }),
    svgEl('path', { d: 'M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round' }),
  );
  return svg;
}

export function checkIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.appendChild(
    svgEl('path', {
      d: 'M3.2 8.4l3.1 3.1 6.5-6.8',
      stroke: 'currentColor',
      'stroke-width': 1.6,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  return svg;
}

export function flipHIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('line', { x1: 8, y1: 2.2, x2: 8, y2: 13.8, stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-dasharray': '2 2' }),
    svgEl('path', { d: 'M6 4.5L2.5 8 6 11.5V4.5zM10 4.5L13.5 8 10 11.5V4.5z', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
  );
  return svg;
}

export function flipVIcon(): SVGSVGElement {
  const svg = createSvg(14, 14, '0 0 16 16');
  svg.append(
    svgEl('line', { x1: 2.2, y1: 8, x2: 13.8, y2: 8, stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-dasharray': '2 2' }),
    svgEl('path', { d: 'M4.5 6L8 2.5 11.5 6H4.5zM4.5 10L8 13.5 11.5 10H4.5z', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
  );
  return svg;
}
