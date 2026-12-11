import { BlurFilter, Container, Graphics, Sprite, Texture } from 'pixi.js';
import {
  resolveAssetRect,
  resolveAssetWorldZIndex,
  type SceneAssetInstance,
  type SceneBackground,
  type SceneDocument,
} from '@chatscene/shared';
import { drawBuiltinAssetToCanvas, getBuiltinAssetTexture, loadExternalTexture } from './assetTextures.js';
import { SceneEffectsController } from './effects.js';

const gradientTexCache = new Map<string, Texture>();

function getGradientTexture(bg: Extract<SceneBackground, { kind: 'gradient' }>, width: number, height: number): Texture {
  const key = `${width}x${height}|${bg.angle}|${bg.stops.map((s) => `${s.offset}:${s.color}`).join(',')}`;
  const cached = gradientTexCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const rad = ((bg.angle - 90) * Math.PI) / 180;
    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.hypot(width, height) / 2;
    const x1 = cx - Math.cos(rad) * halfDiag;
    const y1 = cy - Math.sin(rad) * halfDiag;
    const x2 = cx + Math.cos(rad) * halfDiag;
    const y2 = cy + Math.sin(rad) * halfDiag;
    const grad = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const s of bg.stops) grad.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }
  const tex = Texture.from(canvas);
  gradientTexCache.set(key, tex);
  return tex;
}

function parseHexTint(hex: string | undefined): number {
  if (!hex) return 0xffffff;
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
  return m ? parseInt(m[1]!, 16) : 0xffffff;
}

export interface RenderedAssetHandle {
  asset: SceneAssetInstance;
  container: Container;
  sprite: Sprite;
}

/**
 * Единый рендерер сцен из SceneDocument для живого сайта, редактора и предпросмотра.
 */
export class SceneRenderer {
  private readonly bgLayer = new Container();
  private readonly assetsLayer = new Container();
  private readonly effects: SceneEffectsController;
  private readonly assetHandles = new Map<string, RenderedAssetHandle>();
  private renderSeq = 0;
  private doc: SceneDocument | null = null;
  private bgBaseX = 0;
  private bgBaseY = 0;

  private readonly ySortAssets: boolean;

  constructor(
    private readonly world: Container,
    private readonly httpBase = '',
    options?: { ySortAssets?: boolean },
  ) {
    this.ySortAssets = Boolean(options?.ySortAssets);
    this.bgLayer.zIndex = -1_000_000;
    this.assetsLayer.sortableChildren = true;
    this.world.sortableChildren = true;
    // Слой ассетов монтируется напрямую на world по zOrder каждого объекта (чтобы персонажи сортировались по Y между слоями!)
    this.world.addChild(this.bgLayer);
    this.effects = new SceneEffectsController(this.world, this.ySortAssets);
  }

  getBackgroundContainer(): Container {
    return this.bgLayer;
  }

  getAssetHandle(id: string): RenderedAssetHandle | undefined {
    return this.assetHandles.get(id);
  }

  setPaused(paused: boolean): void {
    this.effects.setPaused(paused);
  }

  clear(): void {
    this.renderSeq++;
    this.effects.clear();
    for (const h of this.assetHandles.values()) {
      h.container.destroy({ children: true });
    }
    this.assetHandles.clear();
    for (const ch of this.bgLayer.removeChildren()) ch.destroy({ children: true });
    this.bgLayer.filters = null;
  }

  destroy(): void {
    this.clear();
    this.effects.destroy();
    this.bgLayer.destroy({ children: true });
    this.assetsLayer.destroy({ children: true });
  }

  async applyScene(doc: SceneDocument): Promise<void> {
    const seq = ++this.renderSeq;
    this.clear();
    this.renderSeq = seq;
    this.doc = doc;
    const { width, height } = doc.settings;

    // 1. Фон
    let bgTexture: Texture = Texture.WHITE;
    if (doc.background.kind === 'image') {
      bgTexture = await loadExternalTexture(doc.background.src, this.httpBase);
      if (this.renderSeq !== seq) return;
    } else if (doc.background.kind === 'gradient') {
      bgTexture = getGradientTexture(doc.background, width, height);
    }

    const bgSprite = new Sprite(bgTexture);
    if (doc.background.kind === 'solid') {
      bgSprite.width = width;
      bgSprite.height = height;
      bgSprite.tint = parseHexTint(doc.background.color);
    } else if (doc.background.kind === 'gradient') {
      bgSprite.width = width;
      bgSprite.height = height;
    } else {
      const tw = Math.max(1, bgTexture.width);
      const th = Math.max(1, bgTexture.height);
      const fit = doc.background.fit ?? 'stretch';
      if (fit === 'cover') {
        const s = Math.max(width / tw, height / th);
        bgSprite.width = tw * s;
        bgSprite.height = th * s;
        bgSprite.position.set((width - bgSprite.width) / 2, (height - bgSprite.height) / 2);
      } else if (fit === 'contain') {
        const s = Math.min(width / tw, height / th);
        bgSprite.width = tw * s;
        bgSprite.height = th * s;
        bgSprite.position.set((width - bgSprite.width) / 2, (height - bgSprite.height) / 2);
      } else {
        bgSprite.width = width;
        bgSprite.height = height;
      }
    }
    this.bgBaseX = bgSprite.x;
    this.bgBaseY = bgSprite.y;

    const blurVal = doc.background.blur ?? 0;
    if (blurVal > 0) {
      bgSprite.filters = [new BlurFilter({ strength: blurVal })];
    }

    const bgMask = new Graphics().rect(0, 0, width, height).fill(0xffffff);
    this.bgLayer.mask = bgMask;
    this.bgLayer.addChild(bgMask, bgSprite);

    const dim = doc.background.dim ?? 0;
    if (dim > 0) {
      const dimOverlay = new Graphics().rect(0, 0, width, height).fill({ color: 0x05070b, alpha: dim });
      dimOverlay.eventMode = 'none';
      this.bgLayer.addChild(dimOverlay);
    }

    // 2. Ассеты
    const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
    const loadPromises: Promise<void>[] = [];

    for (const asset of doc.assets) {
      if (asset.hidden || (asset.groupId && groupHidden.has(asset.groupId))) continue;
      const rect = resolveAssetRect(asset, width, height);
      const box = new Container();
      box.zIndex = this.ySortAssets ? resolveAssetWorldZIndex(asset, width, height) : asset.zOrder;
      box.position.set(rect.x, rect.y);
      box.rotation = (asset.rotation * Math.PI) / 180;
      box.alpha = asset.opacity;
      box.eventMode = 'none';

      const sp = new Sprite(Texture.EMPTY);
      sp.anchor.set(rect.ax, rect.ay);
      sp.width = rect.scaledWidth * (asset.flipX ? -1 : 1);
      sp.height = rect.scaledHeight * (asset.flipY ? -1 : 1);
      sp.tint = parseHexTint(asset.tint);
      box.addChild(sp);
      this.world.addChild(box);
      this.assetHandles.set(asset.id, { asset, container: box, sprite: sp });

      if (asset.kind === 'preset') {
        sp.texture = getBuiltinAssetTexture(asset.assetKey, rect.width, rect.height, asset.variant, asset.partColors);
      } else {
        loadPromises.push(
          loadExternalTexture(asset.assetKey, this.httpBase).then((tex) => {
            if (this.renderSeq !== seq || sp.destroyed) return;
            sp.texture = tex;
            sp.width = rect.scaledWidth * (asset.flipX ? -1 : 1);
            sp.height = rect.scaledHeight * (asset.flipY ? -1 : 1);
          }),
        );
      }
    }

    await Promise.all(loadPromises);
    if (this.renderSeq !== seq) return;

    // 3. Эффекты
    this.effects.apply(doc);
  }

  update(dt: number, pointerNorm?: { x: number; y: number } | null): void {
    this.effects.update(dt);
    if (!this.doc) return;
    const parallaxEffect = this.doc.effects.find((e) => e.enabled && e.type === 'parallax');
    const strength = parallaxEffect
      ? Number(parallaxEffect.params.strength ?? this.doc.settings.mouseParallax ?? 0)
      : this.doc.settings.mouseParallax;
    const bgSprite = this.bgLayer.children[1];
    if (bgSprite && strength > 0 && pointerNorm) {
      const tx = this.bgBaseX - pointerNorm.x * strength;
      const ty = this.bgBaseY - pointerNorm.y * strength * 0.5;
      const k = 1 - Math.exp(-6 * Math.min(dt, 0.1));
      bgSprite.x += (tx - bgSprite.x) * k;
      bgSprite.y += (ty - bgSprite.y) * k;
    } else if (bgSprite) {
      bgSprite.x = this.bgBaseX;
      bgSprite.y = this.bgBaseY;
    }
  }
}

const thumbImageCache = new Map<string, Promise<HTMLImageElement | null>>();
function loadHtmlImage(url: string): Promise<HTMLImageElement | null> {
  let p = thumbImageCache.get(url);
  if (!p) {
    p = new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
    thumbImageCache.set(url, p);
  }
  return p;
}

/**
 * Генерирует миниатюру-превью прямо из SceneDocument (без создания отдельных WebGL-контекстов).
 */
export async function renderSceneThumbnailDataUrl(doc: SceneDocument, httpBase = '', outW = 320, outH = 180): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const sx = outW / doc.settings.width;
  const sy = outH / doc.settings.height;

  // Фон
  if (doc.background.kind === 'solid') {
    ctx.fillStyle = doc.background.color;
    ctx.fillRect(0, 0, outW, outH);
  } else if (doc.background.kind === 'gradient') {
    const rad = ((doc.background.angle - 90) * Math.PI) / 180;
    const cx = outW / 2;
    const cy = outH / 2;
    const half = Math.hypot(outW, outH) / 2;
    const grad = ctx.createLinearGradient(cx - Math.cos(rad) * half, cy - Math.sin(rad) * half, cx + Math.cos(rad) * half, cy + Math.sin(rad) * half);
    for (const s of doc.background.stops) grad.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, outW, outH);
  } else {
    const src = doc.background.src.startsWith('/api/')
      ? `${httpBase.replace(/\/$/, '')}${doc.background.src}`
      : `${import.meta.env.BASE_URL}${doc.background.src.replace(/^\/+/, '')}`;
    const img = await loadHtmlImage(src);
    if (img) {
      const iw = Math.max(1, img.naturalWidth || img.width);
      const ih = Math.max(1, img.naturalHeight || img.height);
      const fit = doc.background.fit ?? 'stretch';
      if (fit === 'cover') {
        const s = Math.max(outW / iw, outH / ih);
        const dw = iw * s;
        const dh = ih * s;
        ctx.drawImage(img, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      } else if (fit === 'contain') {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, outW, outH);
        const s = Math.min(outW / iw, outH / ih);
        const dw = iw * s;
        const dh = ih * s;
        ctx.drawImage(img, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      } else {
        ctx.drawImage(img, 0, 0, outW, outH);
      }
    } else {
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 0, outW, outH);
    }
  }

  if ((doc.background.dim ?? 0) > 0) {
    ctx.fillStyle = `rgba(5,7,11,${doc.background.dim})`;
    ctx.fillRect(0, 0, outW, outH);
  }

  // Ассеты
  const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
  const sorted = [...doc.assets]
    .filter((a) => !a.hidden && !(a.groupId && groupHidden.has(a.groupId)))
    .sort((a, b) => a.zOrder - b.zOrder);

  for (const a of sorted) {
    const r = resolveAssetRect(a, doc.settings.width, doc.settings.height);
    ctx.save();
    ctx.globalAlpha = a.opacity;
    ctx.translate(r.x * sx, r.y * sy);
    ctx.rotate((a.rotation * Math.PI) / 180);
    ctx.scale(a.flipX ? -1 : 1, a.flipY ? -1 : 1);
    const drawX = -r.ax * r.scaledWidth * sx;
    const drawY = -r.ay * r.scaledHeight * sy;
    const drawW = r.scaledWidth * sx;
    const drawH = r.scaledHeight * sy;

    if (a.kind === 'preset') {
      const off = document.createElement('canvas');
      off.width = Math.max(16, Math.round(r.width));
      off.height = Math.max(16, Math.round(r.height));
      const octx = off.getContext('2d');
      if (octx) {
        drawBuiltinAssetToCanvas(octx, a.assetKey, off.width, off.height, a.variant, a.partColors);
        ctx.drawImage(off, drawX, drawY, drawW, drawH);
      }
    } else {
      const src = a.assetKey.startsWith('/api/')
        ? `${httpBase.replace(/\/$/, '')}${a.assetKey}`
        : `${import.meta.env.BASE_URL}${a.assetKey.replace(/^\/+/, '')}`;
      const img = await loadHtmlImage(src);
      if (img) ctx.drawImage(img, drawX, drawY, drawW, drawH);
    }
    ctx.restore();
  }

  // Лёгкий намёк на снегопад / эффекты на миниатюре
  if (doc.effects.some((e) => e.enabled && e.type === 'snowfall')) {
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    for (let i = 0; i < 24; i++) {
      const px = ((i * 53 + 17) % outW);
      const py = ((i * 37 + 11) % outH);
      ctx.fillRect(px, py, i % 3 === 0 ? 2 : 1, i % 3 === 0 ? 2 : 1);
    }
  }

  return canvas.toDataURL('image/png');
}
