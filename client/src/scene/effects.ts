import { ColorMatrixFilter, Container, Graphics, Sprite, Texture } from 'pixi.js';
import {
  resolveAssetRect,
  resolveAssetWorldZIndex,
  type SceneAssetInstance,
  type SceneDocument,
  type SceneEffect,
  type Vec2,
} from '@chatscene/shared';

interface Snowflake {
  sprite: Sprite;
  x: number;
  y: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
}

interface SmokePuff {
  sprite: Sprite;
  originX: number;
  originY: number;
  age: number;
  life: number;
  vx: number;
  vy: number;
  swayAmp: number;
  phase: number;
}

interface GarlandLight {
  core: Sprite;
  halo: Sprite;
  glint: Sprite;
  phase: number;
  speed: number;
  intensity: number;
}

interface GlowNode {
  sprite: Sprite;
  baseAlpha: number;
  baseSize: number;
  pulseSpeed: number;
}

interface BokehOrb {
  sprite: Sprite;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  baseAlpha: number;
}

interface FogBand {
  sprite: Sprite;
  x: number;
  speed: number;
  baseAlpha: number;
  width: number;
}

function parseHexNumber(hex: unknown, fallback: number): number {
  if (typeof hex !== 'string') return fallback;
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  return m ? parseInt(m[1]!, 16) : fallback;
}

function numParam(params: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const v = params[key];
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
}

let radialGlowTex: Texture | null = null;
function getRadialGlowTexture(): Texture {
  if (radialGlowTex) return radialGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  radialGlowTex = Texture.from(c);
  return radialGlowTex;
}

/**
 * Единый data-driven контроллер визуальных эффектов (снег, дым, гирлянды, свечение, туман, боке, цветокоррекция).
 * Работает одинаково на публичном сайте, в редакторе сцен и в режиме предпросмотра.
 */
export class SceneEffectsController {
  private readonly backLayer = new Container({ eventMode: 'none' });
  private readonly frontLayer = new Container({ eventMode: 'none' });
  private worldLayers: Container[] = [];
  private snowMask: Graphics | null = null;
  private vignetteOverlay: Graphics | null = null;
  private gradingTintOverlay: Sprite | null = null;
  private colorMatrix: ColorMatrixFilter | null = null;

  private snowflakes: Snowflake[] = [];
  private smokePuffs: SmokePuff[] = [];
  private garlandLights: GarlandLight[] = [];
  private starGlows: Sprite[] = [];
  private glowNodes: GlowNode[] = [];
  private bokehOrbs: BokehOrb[] = [];
  private fogBands: FogBand[] = [];

  private clock = 0;
  private sceneWidth = 640;
  private sceneHeight = 360;
  private paused = false;
  private respectReducedMotion = true;

  constructor(private readonly world: Container, private readonly ySortAssets = false) {
    this.backLayer.zIndex = 60;
    this.frontLayer.zIndex = 10000;
    this.world.addChild(this.backLayer, this.frontLayer);
  }

  private assetDepth(asset: SceneAssetInstance): number {
    return this.ySortAssets ? resolveAssetWorldZIndex(asset, this.sceneWidth, this.sceneHeight) : asset.zOrder;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  private prefersReducedMotion(): boolean {
    if (!this.respectReducedMotion || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  clear(): void {
    if (this.frontLayer.mask) {
      this.frontLayer.mask = null;
    }
    if (this.snowMask) {
      this.snowMask.destroy();
      this.snowMask = null;
    }
    if (this.vignetteOverlay) {
      this.vignetteOverlay.destroy();
      this.vignetteOverlay = null;
    }
    if (this.gradingTintOverlay) {
      this.gradingTintOverlay.destroy();
      this.gradingTintOverlay = null;
    }
    if (this.colorMatrix) {
      this.world.filters = (this.world.filters ?? []).filter((f) => f !== this.colorMatrix);
      this.colorMatrix.destroy();
      this.colorMatrix = null;
    }
    for (const child of this.backLayer.removeChildren()) child.destroy({ children: true });
    for (const child of this.frontLayer.removeChildren()) child.destroy({ children: true });
    for (const wl of this.worldLayers) wl.destroy({ children: true });
    this.worldLayers = [];
    this.snowflakes = [];
    this.smokePuffs = [];
    this.garlandLights = [];
    this.starGlows = [];
    this.glowNodes = [];
    this.bokehOrbs = [];
    this.fogBands = [];
    this.clock = 0;
  }

  destroy(): void {
    this.clear();
    this.backLayer.destroy({ children: true });
    this.frontLayer.destroy({ children: true });
  }

  apply(doc: SceneDocument): void {
    this.clear();
    this.sceneWidth = doc.settings.width;
    this.sceneHeight = doc.settings.height;
    this.respectReducedMotion = doc.settings.respectReducedMotion;

    const mask = new Graphics().rect(0, 0, this.sceneWidth, this.sceneHeight).fill(0xffffff);
    mask.eventMode = 'none';
    this.frontLayer.mask = mask;
    this.world.addChild(mask);
    this.snowMask = mask;

    const assetMap = new Map<string, SceneAssetInstance>();
    const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
    for (const a of doc.assets) {
      if (!a.hidden && !(a.groupId && groupHidden.has(a.groupId))) {
        assetMap.set(a.id, a);
      }
    }

    for (const ef of doc.effects) {
      if (!ef.enabled) continue;
      let targetAsset: SceneAssetInstance | undefined;
      if (ef.target === 'asset') {
        if (!ef.assetId) continue;
        targetAsset = assetMap.get(ef.assetId);
        if (!targetAsset) continue;
      }

      switch (ef.type) {
        case 'smoke':
          this.initSmoke(ef, targetAsset);
          break;
        case 'twinkle':
          this.initTwinkle(ef, targetAsset);
          break;
        case 'snowfall':
          this.initSnowfall(ef);
          break;
        case 'glow':
          this.initGlow(ef, targetAsset);
          break;
        case 'fog':
          this.initFog(ef);
          break;
        case 'bokeh':
          this.initBokeh(ef);
          break;
        case 'colorGrading':
          this.initColorGrading(ef);
          break;
        case 'parallax':
          break;
      }
    }
  }

  private initSmoke(ef: SceneEffect, asset?: SceneAssetInstance): void {
    const color = parseHexNumber(ef.params.color, 0xeef5ff);
    const rate = Math.round(numParam(ef.params, 'rate', 6, 2, 12));
    const speed = numParam(ef.params, 'speed', 1, 0.3, 3);
    const wind = numParam(ef.params, 'wind', 4, -20, 20);

    let points: Vec2[] = [];
    if (Array.isArray(ef.params.points)) {
      points = (ef.params.points as unknown[])
        .filter((p): p is Vec2 => typeof p === 'object' && p !== null && typeof (p as Vec2).x === 'number' && typeof (p as Vec2).y === 'number')
        .slice(0, 16);
    } else if (asset) {
      const rect = resolveAssetRect(asset, this.sceneWidth, this.sceneHeight);
      points = [{ x: rect.left + rect.scaledWidth * 0.5, y: rect.top + 2 }];
    } else {
      points = [{ x: this.sceneWidth * 0.5, y: this.sceneHeight * 0.15 }];
    }

    const layer = new Container({ eventMode: 'none' });
    if (asset && this.ySortAssets) {
      layer.zIndex = this.assetDepth(asset) + 0.05;
      this.world.addChild(layer);
      this.worldLayers.push(layer);
    } else {
      layer.zIndex = asset ? Math.max(60, asset.zOrder + 1) : 60;
      this.backLayer.addChild(layer);
    }

    for (const ch of points) {
      for (let i = 0; i < rate; i++) {
        const sprite = new Sprite(Texture.WHITE);
        sprite.tint = color;
        layer.addChild(sprite);
        const life = (2.4 + Math.random() * 0.8) / speed;
        this.smokePuffs.push({
          sprite,
          originX: ch.x + (Math.random() - 0.5) * 2,
          originY: ch.y,
          age: (i / rate) * life,
          life,
          vx: (wind + (Math.random() - 0.5) * 2.5) * speed,
          vy: (-10 - Math.random() * 4) * speed,
          swayAmp: 1.5 + Math.random() * 1.5,
          phase: Math.random() * Math.PI * 2,
        });
      }
    }
  }

  private addBulb(layer: Container, x: number, y: number, color: number, idx: number, speed: number, intensity: number): void {
    const halo = new Sprite(Texture.WHITE);
    halo.anchor.set(0.5);
    halo.width = 6;
    halo.height = 6;
    halo.position.set(x + 1, y + 1);
    halo.tint = color;

    const core = new Sprite(Texture.WHITE);
    core.width = 2;
    core.height = 2;
    core.position.set(x, y);
    core.tint = color;

    const glint = new Sprite(Texture.WHITE);
    glint.width = 1;
    glint.height = 1;
    glint.position.set(x, y);
    glint.tint = 0xffffff;

    layer.addChild(halo, core, glint);
    this.garlandLights.push({ core, halo, glint, phase: idx * 0.72, speed, intensity });
  }

  private initTwinkle(ef: SceneEffect, asset?: SceneAssetInstance): void {
    const speed = numParam(ef.params, 'speed', 3.0, 0.4, 8);
    const intensity = numParam(ef.params, 'intensity', 1, 0.1, 1);
    const mode = ef.params.mode === 'random' ? 'random' : 'wave';
    const rawPalette = Array.isArray(ef.params.palette) ? ef.params.palette : ['#ff5964', '#ffe066', '#4dd2ff', '#6ef7a7'];
    const palette = rawPalette.map((c) => parseHexNumber(c, 0xffe066));
    if (palette.length === 0) palette.push(0xffe066);

    const shape = typeof ef.params.shape === 'string' ? ef.params.shape : 'strip';

    let idx = this.garlandLights.length;
    const phaseFor = (i: number): number => (mode === 'random' ? Math.random() * Math.PI * 2 : i * 0.72);

    if (shape === 'house_eaves') {
      const layer = new Container({ eventMode: 'none' });
      this.backLayer.addChild(layer);
      const eaves = Array.isArray(ef.params.eaves) ? (ef.params.eaves as { x: number; y: number; w: number }[]) : [];
      for (const h of eaves) {
        for (let lx = h.x + 3; lx < h.x + h.w - 4; lx += 8) {
          this.addBulb(layer, lx, h.y + 27, palette[Math.floor(lx / 8) % palette.length]!, mode === 'random' ? Math.random() * 10 : idx++, speed, intensity);
        }
      }
      const strings = Array.isArray(ef.params.strings)
        ? (ef.params.strings as { x1: number; y1: number; x2: number; y2: number; droop: number }[])
        : [];
      for (const s of strings) {
        const steps = Math.max(1, Math.abs(s.x2 - s.x1));
        for (let i = 0; i <= steps; i += 6) {
          const t = i / steps;
          const bx = Math.round(s.x1 + (s.x2 - s.x1) * t);
          const by = Math.round(s.y1 + (s.y2 - s.y1) * t + Math.sin(t * Math.PI) * s.droop) + 1;
          this.addBulb(layer, bx, by, palette[Math.floor(i / 6) % palette.length]!, mode === 'random' ? Math.random() * 10 : idx++, speed + 0.5, intensity);
        }
      }
      return;
    }

    if (shape === 'tree_garland') {
      const rect = asset ? resolveAssetRect(asset, this.sceneWidth, this.sceneHeight) : null;
      const isLegacyWinterTree = asset?.kind === 'legacy' && asset.assetKey === 'locations/winter/tree.png';
      const treeBase = rect && !isLegacyWinterTree
        ? { x: rect.left + rect.scaledWidth * 0.5, y: rect.top + rect.scaledHeight * 0.94 }
        : ((ef.params.treeBase as Vec2 | undefined) ?? { x: 320, y: 256 });
      const treeLayer = new Container({ eventMode: 'none' });
      treeLayer.zIndex = (asset ? this.assetDepth(asset) : treeBase.y) + 0.05;
      this.world.addChild(treeLayer);
      this.worldLayers.push(treeLayer);

      const garlandRows = rect && !isLegacyWinterTree
        ? [
            { y: rect.top + rect.scaledHeight * 0.34, hw: Math.max(6, Math.round(rect.scaledWidth * 0.14)) },
            { y: rect.top + rect.scaledHeight * 0.49, hw: Math.max(10, Math.round(rect.scaledWidth * 0.22)) },
            { y: rect.top + rect.scaledHeight * 0.64, hw: Math.max(14, Math.round(rect.scaledWidth * 0.30)) },
            { y: rect.top + rect.scaledHeight * 0.78, hw: Math.max(18, Math.round(rect.scaledWidth * 0.38)) },
          ]
        : [
            { y: treeBase.y - 62, hw: 10 },
            { y: treeBase.y - 47, hw: 17 },
            { y: treeBase.y - 31, hw: 24 },
            { y: treeBase.y - 14, hw: 31 },
          ];
      garlandRows.forEach((g, rowIdx) => {
        for (let x = -g.hw + 3; x <= g.hw - 3; x += 4) {
          if (Math.abs(x) % 8 === 3) {
            const droop = Math.round(Math.cos((x / g.hw) * 1.3) * 3);
            this.addBulb(
              treeLayer,
              treeBase.x + x - 1,
              g.y + droop,
              palette[(Math.abs(x) + rowIdx) % palette.length]!,
              phaseFor(idx++),
              speed,
              intensity,
            );
          }
        }
      });
      if (ef.params.star !== false) {
        const star = new Sprite(Texture.WHITE);
        star.anchor.set(0.5);
        const starY = rect && !isLegacyWinterTree ? rect.top + rect.scaledHeight * 0.1 : treeBase.y - 90;
        star.position.set(treeBase.x, starY);
        star.width = 14;
        star.height = 14;
        star.tint = 0xffe67a;
        treeLayer.addChild(star);
        this.starGlows.push(star);
      }
      return;
    }

    // Универсальная гирлянда вдоль ассета или верхней части сцены
    if (asset) {
      const layer = new Container({ eventMode: 'none' });
      layer.zIndex = this.assetDepth(asset) + 0.05;
      this.world.addChild(layer);
      this.worldLayers.push(layer);
      const rect = resolveAssetRect(asset, this.sceneWidth, this.sceneHeight);
      const count = Math.max(4, Math.min(28, Math.round(rect.scaledWidth / 10)));
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const bx = rect.left + rect.scaledWidth * (0.08 + t * 0.84);
        const by = rect.top + rect.scaledHeight * (0.2 + Math.sin(t * Math.PI) * 0.25);
        this.addBulb(layer, bx, by, palette[i % palette.length]!, phaseFor(idx++), speed, intensity);
      }
    } else {
      const layer = new Container({ eventMode: 'none' });
      this.backLayer.addChild(layer);
      const count = 24;
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const bx = 18 + t * (this.sceneWidth - 36);
        const by = 18 + Math.sin(t * Math.PI * 2) * 8;
        this.addBulb(layer, bx, by, palette[i % palette.length]!, phaseFor(idx++), speed, intensity);
      }
    }
  }

  private initSnowfall(ef: SceneEffect): void {
    const count = Math.round(numParam(ef.params, 'density', 115, 10, 220));
    const speed = numParam(ef.params, 'speed', 1, 0.2, 3);
    const wind = numParam(ef.params, 'wind', -5, -40, 40);
    const baseSize = numParam(ef.params, 'size', 1.4, 0.5, 3);
    const color = parseHexNumber(ef.params.color, 0xffffff);

    for (let i = 0; i < count; i++) {
      const near = i % 3 === 0;
      const size = Math.max(1, Math.round((near ? 2 : 1) * (baseSize / 1.4)));
      const sprite = new Sprite(Texture.WHITE);
      sprite.width = size;
      sprite.height = size;
      sprite.tint = i % 5 === 0 && color === 0xffffff ? 0xd9ecff : color;
      sprite.alpha = near ? 0.55 + Math.random() * 0.35 : 0.35 + Math.random() * 0.35;
      const x = Math.random() * this.sceneWidth;
      const y = Math.random() * this.sceneHeight;
      sprite.position.set(x, y);
      this.frontLayer.addChild(sprite);
      this.snowflakes.push({
        sprite,
        x,
        y,
        vy: (near ? 26 + Math.random() * 18 : 14 + Math.random() * 12) * speed,
        vx: (wind + (near ? -2 - Math.random() * 4 : -Math.random() * 3)) * speed,
        swayAmp: near ? 6 + Math.random() * 6 : 3 + Math.random() * 4,
        swayFreq: 0.9 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  private initGlow(ef: SceneEffect, asset?: SceneAssetInstance): void {
    const color = parseHexNumber(ef.params.color, 0xfde68a);
    const intensity = numParam(ef.params, 'intensity', 0.55, 0.1, 1);
    const radius = numParam(ef.params, 'radius', 42, 8, 160);
    const pulseSpeed = numParam(ef.params, 'pulseSpeed', 2, 0, 6);

    const sprite = new Sprite(getRadialGlowTexture());
    sprite.anchor.set(0.5);
    sprite.tint = color;
    sprite.blendMode = 'add';
    if (asset) {
      const rect = resolveAssetRect(asset, this.sceneWidth, this.sceneHeight);
      sprite.position.set(rect.left + rect.scaledWidth * 0.5, rect.top + rect.scaledHeight * 0.5);
    } else {
      sprite.position.set(this.sceneWidth * 0.5, this.sceneHeight * 0.5);
    }
    const diameter = radius * 2;
    sprite.width = diameter;
    sprite.height = diameter;
    sprite.alpha = intensity;
    this.frontLayer.addChild(sprite);
    this.glowNodes.push({ sprite, baseAlpha: intensity, baseSize: diameter, pulseSpeed });
  }

  private initFog(ef: SceneEffect): void {
    const color = parseHexNumber(ef.params.color, 0xcbd5e1);
    const opacity = numParam(ef.params, 'opacity', 0.22, 0.04, 0.6);
    const speed = numParam(ef.params, 'speed', 0.8, 0.1, 3);
    const heightRatio = numParam(ef.params, 'heightRatio', 0.45, 0.15, 1);

    const bandH = this.sceneHeight * heightRatio;
    for (let i = 0; i < 3; i++) {
      const sp = new Sprite(getRadialGlowTexture());
      sp.tint = color;
      const w = this.sceneWidth * 0.95;
      sp.width = w;
      sp.height = bandH * 1.4;
      const x = (i / 3) * this.sceneWidth;
      sp.position.set(x, this.sceneHeight - bandH * (0.65 + i * 0.18));
      sp.alpha = opacity * (0.75 + i * 0.15);
      this.frontLayer.addChild(sp);
      this.fogBands.push({ sprite: sp, x, speed: (8 + i * 5) * speed, baseAlpha: sp.alpha, width: w });
    }
  }

  private initBokeh(ef: SceneEffect): void {
    const count = Math.round(numParam(ef.params, 'count', 18, 4, 45));
    const color = parseHexNumber(ef.params.color, 0xfef3c7);
    const minSize = numParam(ef.params, 'minSize', 6, 3, 24);
    const maxSize = Math.max(minSize, numParam(ef.params, 'maxSize', 18, 6, 48));
    const speed = numParam(ef.params, 'speed', 0.8, 0.1, 3);
    const opacity = numParam(ef.params, 'opacity', 0.3, 0.05, 0.8);

    const tex = getRadialGlowTexture();
    for (let i = 0; i < count; i++) {
      const sp = new Sprite(tex);
      sp.anchor.set(0.5);
      sp.tint = color;
      sp.blendMode = 'add';
      const sz = minSize + Math.random() * (maxSize - minSize);
      sp.width = sz;
      sp.height = sz;
      const x = Math.random() * this.sceneWidth;
      const y = Math.random() * this.sceneHeight;
      sp.position.set(x, y);
      const baseAlpha = opacity * (0.45 + Math.random() * 0.55);
      sp.alpha = baseAlpha;
      this.frontLayer.addChild(sp);
      this.bokehOrbs.push({
        sprite: sp,
        x,
        y,
        vx: (Math.random() - 0.5) * 14 * speed,
        vy: (-4 - Math.random() * 10) * speed,
        phase: Math.random() * Math.PI * 2,
        baseAlpha,
      });
    }
  }

  private initColorGrading(ef: SceneEffect): void {
    const brightness = numParam(ef.params, 'brightness', 1, 0.5, 1.5);
    const contrast = numParam(ef.params, 'contrast', 1, 0.5, 1.5);
    const saturation = numParam(ef.params, 'saturation', 1, 0, 2);
    const vignette = numParam(ef.params, 'vignette', 0.25, 0, 0.85);
    const tintAlpha = numParam(ef.params, 'tintAlpha', 0, 0, 0.5);
    const tint = parseHexNumber(ef.params.tint, 0x3b82f6);

    if (Math.abs(brightness - 1) > 0.02 || Math.abs(contrast - 1) > 0.02 || Math.abs(saturation - 1) > 0.02) {
      const cm = new ColorMatrixFilter();
      if (Math.abs(brightness - 1) > 0.02) cm.brightness(brightness, true);
      if (Math.abs(contrast - 1) > 0.02) cm.contrast(contrast, true);
      if (Math.abs(saturation - 1) > 0.02) cm.saturate(saturation - 1, true);
      this.colorMatrix = cm;
      this.world.filters = [...(this.world.filters ?? []), cm];
    }

    if (tintAlpha > 0.01) {
      const sp = new Sprite(Texture.WHITE);
      sp.width = this.sceneWidth;
      sp.height = this.sceneHeight;
      sp.tint = tint;
      sp.alpha = tintAlpha;
      this.frontLayer.addChild(sp);
      this.gradingTintOverlay = sp;
    }

    if (vignette > 0.01) {
      const g = new Graphics();
      const border = Math.round(Math.min(this.sceneWidth, this.sceneHeight) * 0.14);
      g.rect(0, 0, this.sceneWidth, border).fill({ color: 0x05070b, alpha: vignette * 0.45 });
      g.rect(0, this.sceneHeight - border, this.sceneWidth, border).fill({ color: 0x05070b, alpha: vignette * 0.65 });
      g.rect(0, 0, border, this.sceneHeight).fill({ color: 0x05070b, alpha: vignette * 0.45 });
      g.rect(this.sceneWidth - border, 0, border, this.sceneHeight).fill({ color: 0x05070b, alpha: vignette * 0.45 });
      this.frontLayer.addChild(g);
      this.vignetteOverlay = g;
    }
  }

  update(dt: number): void {
    if (this.paused) return;
    const reduced = this.prefersReducedMotion();
    const stepDt = reduced ? 0 : Math.min(dt, 0.1);
    this.clock += stepDt;

    for (const f of this.snowflakes) {
      if (stepDt > 0) {
        f.y += f.vy * stepDt;
        f.x += f.vx * stepDt;
        if (f.y >= this.sceneHeight) f.y -= this.sceneHeight;
        else if (f.y < 0) f.y += this.sceneHeight;
        if (f.x < 0) f.x += this.sceneWidth;
        else if (f.x >= this.sceneWidth) f.x -= this.sceneWidth;
        const sway = Math.sin(this.clock * f.swayFreq + f.phase) * f.swayAmp;
        f.sprite.position.set((f.x + sway + this.sceneWidth) % this.sceneWidth, f.y);
      }
    }

    for (const p of this.smokePuffs) {
      if (stepDt > 0) {
        p.age += stepDt;
        if (p.age >= p.life) p.age -= p.life;
      }
      const t = p.age / p.life;
      const px = Math.round(p.originX + p.vx * p.age + Math.sin(p.age * 2.4 + p.phase) * p.swayAmp);
      const py = Math.round(p.originY + p.vy * p.age);
      const w = 2 + Math.round(t * 4);
      const h = 2 + Math.round(t * 2);
      p.sprite.width = w;
      p.sprite.height = h;
      p.sprite.position.set(px - Math.floor(w / 2), py - Math.floor(h / 2));
      p.sprite.tint = t < 0.45 ? 0xf2f7ff : 0xd0dfef;
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = Math.max(0, 1 - t);
      p.sprite.alpha = 0.62 * fadeIn * fadeOut * fadeOut;
    }

    for (let i = 0; i < this.garlandLights.length; i++) {
      const g = this.garlandLights[i]!;
      const wave = reduced ? 0.8 : 0.5 + 0.5 * Math.sin(this.clock * g.speed + g.phase);
      const twinkle = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(this.clock * 5.7 + i * 2.13);
      const intensity = Math.min(1, wave * 0.72 + twinkle * 0.42) * g.intensity;
      g.core.alpha = 0.12 + 0.88 * intensity;
      g.halo.alpha = 0.03 + 0.34 * intensity * intensity;
      g.glint.alpha = intensity > 0.72 ? (intensity - 0.72) / 0.28 : 0;
    }

    for (const star of this.starGlows) {
      const pulse = reduced ? 0.7 : 0.5 + 0.5 * Math.sin(this.clock * 2.4);
      star.alpha = 0.14 + 0.24 * pulse;
      const size = 12 + pulse * 5;
      star.width = size;
      star.height = size;
    }

    for (const g of this.glowNodes) {
      const pulse = reduced || g.pulseSpeed <= 0 ? 0.5 : 0.5 + 0.5 * Math.sin(this.clock * g.pulseSpeed);
      g.sprite.alpha = g.baseAlpha * (0.75 + 0.35 * pulse);
      const sz = g.baseSize * (0.94 + 0.12 * pulse);
      g.sprite.width = sz;
      g.sprite.height = sz;
    }

    for (const b of this.bokehOrbs) {
      if (stepDt > 0) {
        b.x = (b.x + b.vx * stepDt + this.sceneWidth) % this.sceneWidth;
        b.y = (b.y + b.vy * stepDt + this.sceneHeight) % this.sceneHeight;
        b.sprite.position.set(b.x, b.y);
      }
      b.sprite.alpha = reduced ? b.baseAlpha : b.baseAlpha * (0.65 + 0.35 * Math.sin(this.clock * 1.6 + b.phase));
    }

    for (const fog of this.fogBands) {
      if (stepDt > 0) {
        fog.x += fog.speed * stepDt;
        if (fog.x > this.sceneWidth) fog.x = -fog.width;
        fog.sprite.x = fog.x;
      }
    }
  }
}
