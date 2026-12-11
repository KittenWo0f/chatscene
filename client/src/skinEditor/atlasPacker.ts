import {
  ALL_SKIN_PART_NAMES,
  SKIN_PART_META,
  type AtlasRegion,
  type RigPartName,
} from '@chatscene/shared';

export type PartGraphicMap = Partial<Record<RigPartName, HTMLCanvasElement>>;
export type PartPivotMap = Partial<Record<RigPartName, { ax: number; ay: number; sx?: number; sy?: number }>>;

export interface PackedAtlasResult {
  atlasCanvas: HTMLCanvasElement;
  atlasPngBase64: string;
  parts: Partial<Record<RigPartName, AtlasRegion>>;
  width: number;
  height: number;
}

/** Извлекает отдельные канвасы деталей из существующего атласа по карте parts. */
export function extractPartsFromAtlas(
  img: CanvasImageSource,
  parts: Partial<Record<RigPartName, AtlasRegion>>,
): PartGraphicMap {
  const out: PartGraphicMap = {};
  for (const key of ALL_SKIN_PART_NAMES) {
    const r = parts[key];
    if (!r || r.w <= 0 || r.h <= 0) continue;
    const c = document.createElement('canvas');
    c.width = r.w;
    c.height = r.h;
    const ctx = c.getContext('2d');
    if (!ctx) continue;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    out[key] = c;
  }
  return out;
}

/** Автоматически раскладывает детали скина в общий PNG-атлас (shelf-packing с отступом 2 px). */
export function packSkinPartsToAtlas(
  partGraphics: PartGraphicMap,
  pivots: PartPivotMap,
  padding = 2,
): PackedAtlasResult {
  const items: Array<{ key: RigPartName; canvas: HTMLCanvasElement; w: number; h: number }> = [];
  let maxW = 64;
  let totalArea = 0;

  for (const key of ALL_SKIN_PART_NAMES) {
    const c = partGraphics[key];
    if (!c || c.width <= 0 || c.height <= 0) continue;
    items.push({ key, canvas: c, w: c.width, h: c.height });
    if (c.width > maxW) maxW = c.width;
    totalArea += (c.width + padding) * (c.height + padding);
  }

  // Если деталей ещё нет — создаём компактный 64x64 прозрачный PNG.
  if (items.length === 0) {
    const empty = document.createElement('canvas');
    empty.width = 64;
    empty.height = 64;
    const dataUrl = empty.toDataURL('image/png');
    return {
      atlasCanvas: empty,
      atlasPngBase64: dataUrl.replace(/^data:image\/png;base64,/, ''),
      parts: {},
      width: 64,
      height: 64,
    };
  }

  const targetSide = Math.ceil(Math.sqrt(totalArea * 1.25) / 16) * 16;
  const sheetW = Math.min(2048, Math.max(256, maxW + padding * 2, targetSide));

  // Сортируем по убыванию высоты для более плотной упаковки по полкам.
  const sorted = [...items].sort((a, b) => b.h - a.h || b.w - a.w);
  let curX = padding;
  let curY = padding;
  let rowH = 0;

  const placements: Array<{
    key: RigPartName;
    canvas: HTMLCanvasElement;
    x: number;
    y: number;
    w: number;
    h: number;
  }> = [];

  for (const item of sorted) {
    if (curX + item.w + padding > sheetW && curX > padding) {
      curX = padding;
      curY += rowH + padding;
      rowH = 0;
    }
    placements.push({
      key: item.key,
      canvas: item.canvas,
      x: curX,
      y: curY,
      w: item.w,
      h: item.h,
    });
    curX += item.w + padding;
    if (item.h > rowH) rowH = item.h;
  }

  const sheetH = Math.min(2048, Math.max(64, Math.ceil((curY + rowH + padding) / 16) * 16));
  const atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = sheetW;
  atlasCanvas.height = sheetH;
  const ctx = atlasCanvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D контекст недоступен');
  ctx.imageSmoothingEnabled = false;

  const parts: Partial<Record<RigPartName, AtlasRegion>> = {};
  for (const p of placements) {
    ctx.drawImage(p.canvas, p.x, p.y);
    const pv = pivots[p.key];
    const meta = SKIN_PART_META[p.key];
    const defaultAx = Math.round(p.w * (meta.defaultPivot[0] / meta.defaultSize[0]));
    const defaultAy = Math.round(p.h * (meta.defaultPivot[1] / meta.defaultSize[1]));
    parts[p.key] = {
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
      ax: pv ? pv.ax : defaultAx,
      ay: pv ? pv.ay : defaultAy,
      ...(pv?.sx !== undefined && Math.abs(pv.sx - 1) >= 0.001 ? { sx: pv.sx } : {}),
      ...(pv?.sy !== undefined && Math.abs(pv.sy - 1) >= 0.001 ? { sy: pv.sy } : {}),
    };
  }

  const dataUrl = atlasCanvas.toDataURL('image/png');
  return {
    atlasCanvas,
    atlasPngBase64: dataUrl.replace(/^data:image\/png;base64,/, ''),
    parts,
    width: sheetW,
    height: sheetH,
  };
}

/** Декодирует проверенный сервером PNG/SVG в offscreen-canvas детали. */
export async function decodeValidatedPartToCanvas(
  mime: 'image/png' | 'image/svg+xml',
  dataBase64: string,
  targetSize?: { maxSide?: number },
): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.src = `data:${mime};base64,${dataBase64}`;
  await img.decode();

  let w = img.naturalWidth || 32;
  let h = img.naturalHeight || 32;
  const maxSide = targetSize?.maxSide ?? 512;
  if (w > maxSide || h > maxSide) {
    const k = maxSide / Math.max(w, h);
    w = Math.max(1, Math.round(w * k));
    h = Math.max(1, Math.round(h * k));
  }

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен');
  ctx.imageSmoothingEnabled = mime === 'image/svg+xml';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

/** Клонирует/трансформирует канвас детали (отражение по горизонтали или масштабирование). */
export function transformPartCanvas(
  src: HTMLCanvasElement,
  opts: { flipX?: boolean; width?: number; height?: number } = {},
): HTMLCanvasElement {
  const w = Math.max(1, Math.min(512, Math.round(opts.width ?? src.width)));
  const h = Math.max(1, Math.min(512, Math.round(opts.height ?? src.height)));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.imageSmoothingEnabled = false;
  ctx.save();
  if (opts.flipX) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(src, 0, 0, w, h);
  ctx.restore();
  return c;
}

/** Подбирает слот рига по имени файла при пакетной загрузке (например head.png, arm_l.png, faceAcc.svg). */
export function matchPartNameFromFilename(filename: string): RigPartName | null {
  const base = filename.replace(/\.[^.]+$/, '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!base) return null;
  for (const key of ALL_SKIN_PART_NAMES) {
    if (key.toLowerCase().replace(/[^a-z0-9]/g, '') === base) {
      return key;
    }
  }
  if (base === 'leftarm' || base === 'arml') return 'armL';
  if (base === 'rightarm' || base === 'armr') return 'armR';
  if (base === 'leftleg' || base === 'legl') return 'legL';
  if (base === 'rightleg' || base === 'legr') return 'legR';
  if (base === 'blink' || base === 'headblink') return 'headBlink';
  if (base === 'glasses' || base === 'mask') return 'faceAcc';
  if (base === 'backpack' || base === 'cape' || base === 'wings') return 'backAcc';
  return null;
}

/** Конвертирует base64 PNG строку в data URL. */
export function pngBase64ToDataUrl(base64: string): string {
  return `data:image/png;base64,${base64}`;
}
