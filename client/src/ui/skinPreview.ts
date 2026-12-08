import { evaluateSkeletonMatrices, type ChatRole, type SkinManifest } from '@chatscene/shared';
import { drawRoleOnPreview } from '../roleBadges.js';
import { loadSkeleton } from '../skins.js';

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

function skinUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

/** Собирает позу покоя (idle t=0) из 2x пиксель-арт атласа и skeleton.json с кешированием. */
export function loadSkinThumb(id: string): Promise<SkinThumb | null> {
  let p = skinThumbCache.get(id);
  if (!p) {
    p = (async () => {
      try {
        const [res, skel] = await Promise.all([fetch(skinUrl(id, 'manifest.json')), loadSkeleton()]);
        if (!res.ok || !skel) return null;
        const m = (await res.json()) as SkinManifest;
        const img = new Image();
        img.src = skinUrl(id, m.atlas);
        await img.decode();

        const hdScale = 2;
        const frameWidth = 24;
        const frameHeight = 34;
        const anchorX = 12;
        const anchorY = 31;

        const c = document.createElement('canvas');
        c.width = frameWidth * hdScale;
        c.height = frameHeight * hdScale;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = false;

        const mats = evaluateSkeletonMatrices(skel, 'idle', 0);
        const rigToCanvas = m.rigScale * hdScale;
        for (const slot of skel.slots) {
          const region = m.parts[slot.part];
          if (!region || region.w <= 0 || region.h <= 0) continue;
          const mat = mats[slot.bone];
          ctx.save();
          ctx.translate(anchorX * hdScale, anchorY * hdScale);
          ctx.scale(rigToCanvas, rigToCanvas);
          ctx.transform(mat.a, mat.b, mat.c, mat.d, mat.tx, mat.ty);
          ctx.drawImage(img, region.x, region.y, region.w, region.h, -region.ax, -region.ay, region.w, region.h);
          ctx.restore();
        }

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
    skinThumbCache.set(id, p);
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
