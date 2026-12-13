import { Assets, Texture } from 'pixi.js';
import { BUILTIN_ASSET_BY_ID } from '@chatscene/shared';
import { paintWinterAsset } from './winterAssetArt.js';

const SCALE = 2;
const canvasTextureCache = new Map<string, Texture>();
const thumbDataUrlCache = new Map<string, string>();
const externalTextureCache = new Map<string, Promise<Texture>>();

const WINTER_REFERENCES = [
  { key: 'tree', file: 'tree.png', crop: [590, 326, 164, 229] },
  { key: 'snowman', file: 'snowman.png' },
  { key: 'bench', file: 'bench.png' },
] as const;

const referenceSprites = new Map<string, HTMLCanvasElement>();
let referenceLoad: Promise<void> | undefined;

/** These presets reuse the pixels from the live square, including the tree's gifts and ornaments. */
export function preloadBuiltinAssetArt(): Promise<void> {
  referenceLoad ??= Promise.all(WINTER_REFERENCES.map((ref) => new Promise<void>((done) => {
    const image = new Image();
    image.onload = () => {
      const [x, y, w, h] = 'crop' in ref ? ref.crop : [0, 0, image.naturalWidth, image.naturalHeight];
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
        referenceSprites.set(ref.key, canvas);
      }
      done();
    };
    image.onerror = () => done();
    image.src = resolveAssetSrcUrl(`locations/winter/${ref.file}`);
  }))).then(() => undefined);
  return referenceLoad;
}

function colorVal(parts: Record<string, string> | undefined, key: string, fallback: string): string {
  const v = parts?.[key];
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

function referenceMaterial(key: string, r: number, g: number, b: number, y: number): string | null {
  const bright = Math.max(r, g, b);
  const dark = Math.min(r, g, b);
  if (key === 'tree') {
    if (y < 0.21 && r > 165 && g > 120 && g > b + 24) return 'star';
    if (g > r + 12 && g > b + 5) return 'foliage';
    if (r > g + 16 && g > b + 9 && r < 166) return 'trunk';
    if (dark > 140 && bright - dark < 35) return 'snow';
    if (bright > 139 && bright - dark > 45) return 'ornaments';
  } else if (key === 'bench') {
    if (r > b + 12) return 'wood';
    if (dark > 181) return 'snow';
    if (bright < 120) return 'frame';
  } else if (key === 'snowman') {
    if (r > g + 45 && g > b + 15) return 'nose';
    if (r > g + 36 && r > b + 36) return 'scarf';
    if (dark > 128) return 'body';
    if (y < 0.3 && bright < 122) return 'hat';
  }
  return null;
}

function recolorReference(
  source: HTMLCanvasElement,
  key: string,
  colors: Readonly<Record<string, string>>,
  defaults: Readonly<Record<string, string>>,
): HTMLCanvasElement {
  const replacements = new Map<string, number>();
  for (const [part, color] of Object.entries(colors)) {
    if (color.toLowerCase() !== defaults[part]?.toLowerCase()) {
      replacements.set(part, Number.parseInt(color.slice(1), 16));
    }
  }
  if (!replacements.size) return source;

  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0);
  const { width, height } = canvas;
  const pixels = ctx.getImageData(0, 0, width, height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 12) continue;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const part = referenceMaterial(key, r, g, b, Math.floor(i / 4 / width) / height);
    if (!part) continue;
    const tint = replacements.get(part);
    if (tint === undefined) continue;
    const base = Number.parseInt(defaults[part]!.slice(1), 16);
    const brightness = (r * 0.21 + g * 0.72 + b * 0.07);
    const baseBrightness = ((base >> 16) & 255) * 0.21 + ((base >> 8) & 255) * 0.72 + (base & 255) * 0.07;
    const delta = brightness - baseBrightness;
    data[i] = ((tint >> 16) & 255) + delta;
    data[i + 1] = ((tint >> 8) & 255) + delta;
    data[i + 2] = (tint & 255) + delta;
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

export function drawBuiltinAssetToCanvas(
  ctx: CanvasRenderingContext2D,
  assetKey: string,
  w: number,
  h: number,
  variant?: string,
  partColors?: Record<string, string>,
): void {
  ctx.clearRect(0, 0, w, h);
  const preset = BUILTIN_ASSET_BY_ID.get(assetKey);
  if (!preset) return;

  const defaults: Record<string, string> = {};
  const colors: Record<string, string> = {};
  for (const part of preset.parts) {
    defaults[part.key] = part.defaultColor;
    colors[part.key] = colorVal(partColors, part.key, part.defaultColor);
  }

  const style = variant ?? preset.defaultVariant;
  const reference = style === preset.defaultVariant ? referenceSprites.get(assetKey) : undefined;
  let source: HTMLCanvasElement;
  if (reference) {
    source = recolorReference(reference, assetKey, colors, defaults);
  } else {
    source = document.createElement('canvas');
    source.width = preset.width;
    source.height = preset.height;
    const art = source.getContext('2d');
    if (!art) return;
    paintWinterAsset(art, assetKey, style, colors);
  }

  const scale = Math.min(w / source.width, h / source.height);
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, Math.floor((w - width) / 2), Math.floor((h - height) / 2), width, height);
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
