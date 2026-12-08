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
