import { Assets, Texture } from 'pixi.js';
import { BUILTIN_ASSET_BY_ID } from '@chatscene/shared';

const SCALE = 2;
const canvasTextureCache = new Map<string, Texture>();
const thumbDataUrlCache = new Map<string, string>();
const externalTextureCache = new Map<string, Promise<Texture>>();

function colorVal(parts: Record<string, string> | undefined, key: string, fallback: string): string {
  const v = parts?.[key];
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

function fillRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawPolygon(ctx: CanvasRenderingContext2D, pts: [number, number][], fill: string, stroke?: string): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

export function drawBuiltinAssetToCanvas(
  ctx: CanvasRenderingContext2D,
  assetKey: string,
  w: number,
  h: number,
  variant?: string,
  partColors?: Record<string, string>,
): void {
  const preset = BUILTIN_ASSET_BY_ID.get(assetKey);
  const parts: Record<string, string> = {};
  if (preset) {
    for (const p of preset.parts) parts[p.key] = colorVal(partColors, p.key, p.defaultColor);
  }
  const v = variant ?? preset?.defaultVariant ?? 'default';

  ctx.save();
  ctx.clearRect(0, 0, w, h);

  switch (assetKey) {
    case 'tree': {
      const foliage = parts.foliage ?? '#1f6f43';
      const snow = parts.snow ?? '#e8f4ff';
      const trunk = parts.trunk ?? '#5c3c24';
      const star = parts.star ?? '#ffe67a';
      const ornaments = parts.ornaments ?? '#ff5964';
      // Тень
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.94, w * 0.34, h * 0.045, 0, 0, Math.PI * 2);
      ctx.fill();
      // Ствол
      fillRoundRect(ctx, w * 0.43, h * 0.78, w * 0.14, h * 0.16, 2, trunk);
      // Ярусы ели
      const tiers = [
        { top: 0.14, bot: 0.44, hw: 0.22 },
        { top: 0.32, bot: 0.64, hw: 0.33 },
        { top: 0.50, bot: 0.84, hw: 0.44 },
      ];
      for (const t of tiers) {
        drawPolygon(ctx, [[w * 0.5, h * t.top], [w * (0.5 - t.hw), h * t.bot], [w * (0.5 + t.hw), h * t.bot]], foliage);
        if (v === 'snowy' || v === 'decorated') {
          drawPolygon(
            ctx,
            [
              [w * 0.5, h * t.top],
              [w * (0.5 - t.hw * 0.46), h * (t.top + (t.bot - t.top) * 0.38)],
              [w * 0.5, h * (t.top + (t.bot - t.top) * 0.26)],
              [w * (0.5 + t.hw * 0.46), h * (t.top + (t.bot - t.top) * 0.38)],
            ],
            snow,
          );
        }
      }
      if (v === 'decorated') {
        const balls: [number, number, string][] = [
          [0.42, 0.38, ornaments],
          [0.58, 0.41, '#ffe066'],
          [0.37, 0.56, '#4dd2ff'],
          [0.52, 0.58, ornaments],
          [0.64, 0.60, '#ffe066'],
          [0.32, 0.75, '#ffe066'],
          [0.48, 0.73, '#4dd2ff'],
          [0.67, 0.76, ornaments],
        ];
        for (const [bx, by, col] of balls) {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(w * bx, h * by, Math.max(2, w * 0.042), 0, Math.PI * 2);
          ctx.fill();
        }
        // Звезда
        ctx.fillStyle = star;
        ctx.beginPath();
        const sx = w * 0.5;
        const sy = h * 0.1;
        const rOut = w * 0.09;
        const rIn = w * 0.04;
        for (let i = 0; i < 10; i++) {
          const ang = -Math.PI / 2 + (i * Math.PI) / 5;
          const r = i % 2 === 0 ? rOut : rIn;
          const px = sx + Math.cos(ang) * r;
          const py = sy + Math.sin(ang) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
      break;
    }

    case 'snowman': {
      const body = parts.body ?? '#f4f8ff';
      const scarf = parts.scarf ?? '#d94848';
      const hat = parts.hat ?? '#2c3447';
      const nose = parts.nose ?? '#f97316';
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.92, w * 0.35, h * 0.06, 0, 0, Math.PI * 2);
      ctx.fill();
      // Нижний, средний, верхний ком
      for (const [cy, rx] of [[0.76, 0.31], [0.54, 0.24], [0.34, 0.18]] as const) {
        ctx.fillStyle = body;
        ctx.strokeStyle = '#9bb8d6';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(w * 0.5, h * cy, w * rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      // Глаза и пуговицы
      ctx.fillStyle = '#1e293b';
      for (const [px, py] of [[0.44, 0.31], [0.56, 0.31], [0.5, 0.51], [0.5, 0.6]] as const) {
        ctx.beginPath();
        ctx.arc(w * px, h * py, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      // Морковка
      drawPolygon(ctx, [[w * 0.5, h * 0.34], [w * 0.68, h * 0.37], [w * 0.5, h * 0.39]], nose);
      if (v === 'scarf') {
        fillRoundRect(ctx, w * 0.32, h * 0.42, w * 0.36, h * 0.08, 2, scarf);
        fillRoundRect(ctx, w * 0.56, h * 0.45, w * 0.11, h * 0.18, 2, scarf);
        fillRoundRect(ctx, w * 0.28, h * 0.2, w * 0.44, h * 0.05, 1, hat);
        fillRoundRect(ctx, w * 0.35, h * 0.06, w * 0.3, h * 0.15, 2, hat);
        fillRoundRect(ctx, w * 0.35, h * 0.17, w * 0.3, h * 0.035, 0, scarf);
      }
      break;
    }

    case 'sleigh': {
      const body = parts.body ?? '#b91c1c';
      const trim = parts.trim ?? '#fbbf24';
      const runners = parts.runners ?? '#cbd5e1';
      ctx.strokeStyle = runners;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w * 0.1, h * 0.85);
      ctx.lineTo(w * 0.84, h * 0.85);
      ctx.quadraticCurveTo(w * 0.96, h * 0.82, w * 0.92, h * 0.66);
      ctx.stroke();
      fillRoundRect(ctx, w * 0.24, h * 0.72, 4, h * 0.13, 1, runners);
      fillRoundRect(ctx, w * 0.68, h * 0.72, 4, h * 0.13, 1, runners);
      drawPolygon(
        ctx,
        [
          [w * 0.12, h * 0.32],
          [w * 0.32, h * 0.32],
          [w * 0.42, h * 0.52],
          [w * 0.82, h * 0.52],
          [w * 0.76, h * 0.74],
          [w * 0.16, h * 0.74],
        ],
        body,
        trim,
      );
      fillRoundRect(ctx, w * 0.12, h * 0.29, w * 0.2, h * 0.06, 2, trim);
      fillRoundRect(ctx, w * 0.42, h * 0.5, w * 0.4, h * 0.05, 2, trim);
      break;
    }

    case 'garland': {
      const wire = parts.wire ?? '#1f2937';
      const c1 = parts.bulb1 ?? '#ff5964';
      const c2 = parts.bulb2 ?? '#ffe066';
      const c3 = parts.bulb3 ?? '#4dd2ff';
      const palette = v === 'warm' ? ['#fde047', '#f59e0b', '#fef08a'] : v === 'ice' ? ['#bae6fd', '#38bdf8', '#e0f2fe'] : [c1, c2, c3];
      ctx.strokeStyle = wire;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.03, h * 0.2);
      ctx.quadraticCurveTo(w * 0.5, h * 0.75, w * 0.97, h * 0.2);
      ctx.stroke();
      const count = 9;
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const bx = w * (0.04 + t * 0.92);
        const by = (1 - t) * (1 - t) * h * 0.2 + 2 * (1 - t) * t * h * 0.75 + t * t * h * 0.2;
        const col = palette[i % palette.length]!;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(bx, by + 3, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'stall': {
      const roof = parts.roof ?? '#dc2626';
      const stripe = parts.stripe ?? '#f8fafc';
      const wood = parts.wood ?? '#7c4a2d';
      const accent = parts.accent ?? '#fbbf24';
      fillRoundRect(ctx, w * 0.1, h * 0.32, w * 0.8, h * 0.62, 3, wood);
      fillRoundRect(ctx, w * 0.16, h * 0.36, w * 0.68, h * 0.26, 2, '#1e293b');
      fillRoundRect(ctx, w * 0.08, h * 0.6, w * 0.84, h * 0.09, 2, accent);
      // Тент полосками
      const stripes = 6;
      const sw = (w * 0.92) / stripes;
      for (let i = 0; i < stripes; i++) {
        fillRoundRect(ctx, w * 0.04 + i * sw, h * 0.08, sw + 0.5, h * 0.24, 2, i % 2 === 0 ? roof : stripe);
      }
      fillRoundRect(ctx, w * 0.24, h * 0.14, w * 0.52, h * 0.11, 3, accent);
      break;
    }

    case 'candy_cane': {
      const base = parts.base ?? '#f8fafc';
      const stripe = parts.stripe ?? '#ef4444';
      const col2 = v === 'mint' ? '#10b981' : stripe;
      ctx.lineCap = 'round';
      ctx.strokeStyle = base;
      ctx.lineWidth = w * 0.28;
      ctx.beginPath();
      ctx.moveTo(w * 0.68, h * 0.9);
      ctx.lineTo(w * 0.68, h * 0.32);
      ctx.arc(w * 0.48, h * 0.32, w * 0.2, 0, Math.PI, true);
      ctx.stroke();
      ctx.strokeStyle = col2;
      ctx.setLineDash([4, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      break;
    }

    case 'gifts': {
      const box1 = parts.box1 ?? '#ef4444';
      const box2 = parts.box2 ?? '#3b82f6';
      const ribbon = parts.ribbon ?? '#fde047';
      fillRoundRect(ctx, w * 0.1, h * 0.42, w * 0.52, h * 0.52, 3, box1);
      fillRoundRect(ctx, w * 0.33, h * 0.42, w * 0.07, h * 0.52, 0, ribbon);
      fillRoundRect(ctx, w * 0.1, h * 0.62, w * 0.52, h * 0.12, 0, ribbon);
      if (v === 'stack') {
        fillRoundRect(ctx, w * 0.46, h * 0.54, w * 0.44, h * 0.4, 3, box2);
        fillRoundRect(ctx, w * 0.65, h * 0.54, w * 0.06, h * 0.4, 0, ribbon);
        fillRoundRect(ctx, w * 0.46, h * 0.7, w * 0.44, h * 0.1, 0, ribbon);
      }
      break;
    }

    case 'pine': {
      const foliage = parts.foliage ?? '#1b5e3c';
      const snow = parts.snow ?? '#e2f1ff';
      const trunk = parts.trunk ?? '#4b3322';
      fillRoundRect(ctx, w * 0.42, h * 0.76, w * 0.16, h * 0.18, 2, trunk);
      for (const t of [
        { top: 0.08, bot: 0.38, hw: 0.2 },
        { top: 0.25, bot: 0.58, hw: 0.31 },
        { top: 0.44, bot: 0.8, hw: 0.42 },
      ]) {
        drawPolygon(ctx, [[w * 0.5, h * t.top], [w * (0.5 - t.hw), h * t.bot], [w * (0.5 + t.hw), h * t.bot]], foliage);
        if (v === 'snowy') {
          drawPolygon(ctx, [[w * 0.5, h * t.top], [w * (0.5 - t.hw * 0.45), h * (t.top + 0.12)], [w * (0.5 + t.hw * 0.45), h * (t.top + 0.12)]], snow);
        }
      }
      break;
    }

    case 'oak':
    case 'blossom': {
      const crown = v === 'autumn' ? '#d97706' : v === 'white' ? '#f8fafc' : (parts.crown ?? '#3b7a3d');
      const hi = v === 'autumn' ? '#fbbf24' : v === 'white' ? '#fbcfe8' : (parts.highlight ?? '#5fa352');
      const trunk = parts.trunk ?? '#5c3c24';
      fillRoundRect(ctx, w * 0.43, h * 0.58, w * 0.14, h * 0.36, 2, trunk);
      for (const [cx, cy, r, col] of [
        [0.5, 0.36, 0.28, crown],
        [0.32, 0.44, 0.2, crown],
        [0.68, 0.44, 0.2, crown],
        [0.44, 0.28, 0.17, hi],
      ] as const) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(w * cx, h * cy, w * r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'pond': {
      const water = v === 'frozen' ? '#bae6fd' : (parts.water ?? '#2563eb');
      const shore = parts.shore ?? '#64748b';
      const ripple = parts.ripple ?? '#93c5fd';
      ctx.fillStyle = shore;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.5, w * 0.47, h * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = water;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.5, w * 0.41, h * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = ripple;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.32, h * 0.44);
      ctx.lineTo(w * 0.52, h * 0.44);
      ctx.moveTo(w * 0.48, h * 0.58);
      ctx.lineTo(w * 0.66, h * 0.58);
      ctx.stroke();
      break;
    }

    case 'bush': {
      const foliage = parts.foliage ?? '#2d6a4f';
      const snow = parts.snow ?? '#e6f2ff';
      for (const [cx, cy, r] of [[0.32, 0.6, 0.22], [0.68, 0.6, 0.22], [0.5, 0.48, 0.28]] as const) {
        ctx.fillStyle = foliage;
        ctx.beginPath();
        ctx.arc(w * cx, h * cy, w * r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (v === 'snowy') {
        ctx.fillStyle = snow;
        ctx.beginPath();
        ctx.ellipse(w * 0.5, h * 0.32, w * 0.24, h * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'bench': {
      const wood = parts.wood ?? '#8b5a2b';
      const frame = parts.frame ?? '#334155';
      const snow = parts.snow ?? '#e8f4ff';
      fillRoundRect(ctx, w * 0.12, h * 0.45, w * 0.08, h * 0.48, 1, frame);
      fillRoundRect(ctx, w * 0.8, h * 0.45, w * 0.08, h * 0.48, 1, frame);
      fillRoundRect(ctx, w * 0.06, h * 0.2, w * 0.88, h * 0.14, 2, wood);
      fillRoundRect(ctx, w * 0.06, h * 0.38, w * 0.88, h * 0.14, 2, wood);
      fillRoundRect(ctx, w * 0.04, h * 0.58, w * 0.92, h * 0.16, 2, wood);
      if (v === 'snowy') fillRoundRect(ctx, w * 0.06, h * 0.16, w * 0.88, h * 0.08, 2, snow);
      break;
    }

    case 'lantern': {
      const post = parts.post ?? '#1e293b';
      const glow = v === 'unlit' ? '#64748b' : (parts.glow ?? '#fde68a');
      const cap = parts.cap ?? '#334155';
      fillRoundRect(ctx, w * 0.44, h * 0.3, w * 0.12, h * 0.65, 2, post);
      fillRoundRect(ctx, w * 0.3, h * 0.9, w * 0.4, h * 0.08, 2, post);
      fillRoundRect(ctx, w * 0.26, h * 0.14, w * 0.48, h * 0.18, 3, glow);
      drawPolygon(ctx, [[w * 0.5, h * 0.04], [w * 0.18, h * 0.16], [w * 0.82, h * 0.16]], cap);
      break;
    }

    case 'snow_lantern': {
      const snow = parts.snow ?? '#e2e8f0';
      const glow = v === 'dim' ? '#64748b' : (parts.glow ?? '#fbbf24');
      fillRoundRect(ctx, w * 0.16, h * 0.62, w * 0.68, h * 0.3, 5, snow);
      fillRoundRect(ctx, w * 0.22, h * 0.26, w * 0.56, h * 0.38, 4, snow);
      fillRoundRect(ctx, w * 0.36, h * 0.38, w * 0.28, h * 0.2, 2, glow);
      drawPolygon(ctx, [[w * 0.5, h * 0.08], [w * 0.14, h * 0.28], [w * 0.86, h * 0.28]], snow);
      break;
    }

    case 'fountain': {
      const stone = parts.stone ?? '#94a3b8';
      const water = parts.water ?? '#38bdf8';
      const foam = parts.foam ?? '#e0f2fe';
      ctx.fillStyle = stone;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.72, w * 0.46, h * 0.22, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = v === 'dry' ? '#64748b' : water;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.68, w * 0.38, h * 0.15, 0, 0, Math.PI * 2);
      ctx.fill();
      fillRoundRect(ctx, w * 0.42, h * 0.36, w * 0.16, h * 0.32, 3, stone);
      fillRoundRect(ctx, w * 0.3, h * 0.32, w * 0.4, h * 0.1, 3, stone);
      if (v === 'active') {
        ctx.fillStyle = foam;
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.2, w * 0.08, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'mailbox': {
      const body = v === 'blue' ? '#2563eb' : (parts.body ?? '#dc2626');
      const post = parts.post ?? '#334155';
      const accent = parts.accent ?? '#fde047';
      fillRoundRect(ctx, w * 0.43, h * 0.48, w * 0.14, h * 0.46, 2, post);
      fillRoundRect(ctx, w * 0.22, h * 0.18, w * 0.56, h * 0.36, 5, body);
      fillRoundRect(ctx, w * 0.3, h * 0.28, w * 0.4, h * 0.07, 1, '#0f172a');
      fillRoundRect(ctx, w * 0.76, h * 0.24, w * 0.12, h * 0.16, 1, accent);
      break;
    }

    default: {
      fillRoundRect(ctx, 2, 2, w - 4, h - 4, 4, '#64748b');
      break;
    }
  }
  ctx.restore();
}

export function getBuiltinAssetTexture(
  assetKey: string,
  width: number,
  height: number,
  variant?: string,
  partColors?: Record<string, string>,
): Texture {
  const rw = Math.max(8, Math.round(width * SCALE));
  const rh = Math.max(8, Math.round(height * SCALE));
  const colorKey = partColors
    ? Object.keys(partColors)
        .sort()
        .map((k) => `${k}:${partColors[k]}`)
        .join(',')
    : '';
  const cacheKey = `${assetKey}|${rw}x${rh}|${variant ?? ''}|${colorKey}`;
  const existing = canvasTextureCache.get(cacheKey);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = rw;
  canvas.height = rh;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    drawBuiltinAssetToCanvas(ctx, assetKey, rw, rh, variant, partColors);
  }
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  canvasTextureCache.set(cacheKey, tex);
  return tex;
}

export function getBuiltinAssetThumbUrl(assetKey: string, width = 64, height = 64, variant?: string, partColors?: Record<string, string>): string {
  const key = `${assetKey}|${width}x${height}|${variant ?? ''}|${JSON.stringify(partColors ?? {})}`;
  const cached = thumbDataUrlCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) drawBuiltinAssetToCanvas(ctx, assetKey, width, height, variant, partColors);
  const url = canvas.toDataURL('image/png');
  thumbDataUrlCache.set(key, url);
  return url;
}

export function resolveAssetSrcUrl(src: string, httpBase = ''): string {
  if (src.startsWith('/api/')) {
    return httpBase ? `${httpBase.replace(/\/$/, '')}${src}` : src;
  }
  return `${import.meta.env.BASE_URL}${src.replace(/^\/+/, '')}`;
}

export function loadExternalTexture(src: string, httpBase = ''): Promise<Texture> {
  const url = resolveAssetSrcUrl(src, httpBase);
  let pending = externalTextureCache.get(url);
  if (!pending) {
    pending = Assets.load<Texture>({ src: url, data: { scaleMode: 'nearest' } }).catch(() => Texture.EMPTY);
    externalTextureCache.set(url, pending);
  }
  return pending;
}
