import {
  evaluateSkeletonMatrices,
  resolveSkinSlotsOrdered,
  type AnimName,
  type ChatRole,
  type SkeletonData,
  type SkinManifest,
} from '@chatscene/shared';
import { drawRoleOnPreview } from '../roleBadges.js';
import { fetchSkinManifest, getSkinVersion, loadSkeleton, resolveSkinAtlasUrl, skinAssetUrl } from '../skins.js';

export interface SkinThumb {
  name: string;
  frameWidth: number;
  frameHeight: number;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  src: HTMLCanvasElement;
}

const skinThumbCache = new Map<string, Promise<SkinThumb | null>>();

export function invalidateSkinThumb(id: string): void {
  const prefix = `${id}@`;
  for (const key of skinThumbCache.keys()) {
    if (key.startsWith(prefix)) skinThumbCache.delete(key);
  }
}

export function renderSkinPoseCanvas(
  manifest: SkinManifest,
  img: CanvasImageSource,
  skel: SkeletonData,
  opts: {
    anim?: AnimName;
    time?: number;
    hdScale?: number;
    frameWidth?: number;
    frameHeight?: number;
    anchorX?: number;
    anchorY?: number;
  } = {},
): HTMLCanvasElement | null {
  const hdScale = opts.hdScale ?? 2;
  const frameWidth = opts.frameWidth ?? 24;
  const frameHeight = opts.frameHeight ?? 34;
  const anchorX = opts.anchorX ?? 12;
  const anchorY = opts.anchorY ?? 31;

  const c = document.createElement('canvas');
  c.width = frameWidth * hdScale;
  c.height = frameHeight * hdScale;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;

  const mats = evaluateSkeletonMatrices(skel, opts.anim ?? 'idle', opts.time ?? 0);
  const rigToCanvas = (manifest.rigScale || 0.5) * hdScale;
  const orderedSlots = resolveSkinSlotsOrdered(skel.slots, manifest.slotOrder);
  for (const slot of orderedSlots) {
    const region = manifest.parts[slot.part];
    if (!region || region.w <= 0 || region.h <= 0) continue;
    const mat = mats[slot.bone];
    ctx.save();
    ctx.translate(anchorX * hdScale, anchorY * hdScale);
    ctx.scale(rigToCanvas, rigToCanvas);
    ctx.transform(mat.a, mat.b, mat.c, mat.d, mat.tx, mat.ty);
    if ((region.sx ?? 1) !== 1 || (region.sy ?? 1) !== 1) {
      ctx.scale(region.sx ?? 1, region.sy ?? 1);
    }
    ctx.drawImage(img, region.x, region.y, region.w, region.h, -region.ax, -region.ay, region.w, region.h);
    ctx.restore();
  }
  return c;
}

/** Собирает позу покоя (idle t=0) из 2x пиксель-арт атласа и skeleton.json с кешированием. */
export function loadSkinThumb(id: string): Promise<SkinThumb | null> {
  const ver = getSkinVersion(id);
  const cacheKey = `${id}@${ver}`;
  let p = skinThumbCache.get(cacheKey);
  if (!p) {
    p = (async () => {
      try {
        const [loaded, skel] = await Promise.all([fetchSkinManifest(id), loadSkeleton()]);
        if (!loaded || !skel) return null;
        const { manifest: m, viaApi } = loaded;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = viaApi ? resolveSkinAtlasUrl(id, m.atlas, ver) : skinAssetUrl(id, m.atlas);
        await img.decode();

        const hdScale = 2;
        const frameWidth = 24;
        const frameHeight = 34;
        const anchorX = 12;
        const anchorY = 31;

        const c = renderSkinPoseCanvas(m, img, skel, {
          anim: 'idle',
          time: 0,
          hdScale,
          frameWidth,
          frameHeight,
          anchorX,
          anchorY,
        });
        if (!c) return null;

        return {
          name: m.name || id,
          frameWidth,
          frameHeight,
          anchorX,
          anchorY,
          width: frameWidth * 2,
          height: frameHeight * 2,
          src: c,
        };
      } catch {
        return null;
      }
    })();
    skinThumbCache.set(cacheKey, p);
  }
  return p;
}

export function makePreviewCanvas(thumb: SkinThumb): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = thumb.src.width;
  c.height = thumb.src.height;
  c.style.cssText = `width:${thumb.width}px;height:${thumb.height}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(thumb.src, 0, 0);
  }
  return c;
}

export function makeCharacterStageCanvas(thumb: SkinThumb, role?: ChatRole): HTMLCanvasElement {
  const scale = 2;
  const logicalW = 38;
  const logicalH = 48;
  const anchorX = 17;
  const anchorY = 44;

  const c = document.createElement('canvas');
  c.width = logicalW * scale;
  c.height = logicalH * scale;
  c.style.cssText = `width:${logicalW * scale}px;height:${logicalH * scale}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  ctx.beginPath();
  ctx.ellipse(anchorX * scale, anchorY * scale + 1, 9 * scale, 2.5 * scale, 0, 0, Math.PI * 2);
  ctx.fill();

  const sx = Math.round((anchorX - thumb.anchorX) * scale);
  const sy = Math.round((anchorY - thumb.anchorY) * scale);
  ctx.drawImage(thumb.src, sx, sy, thumb.frameWidth * scale, thumb.frameHeight * scale);

  if (role) {
    drawRoleOnPreview(ctx, role, scale, anchorX, anchorY);
  }
  return c;
}
